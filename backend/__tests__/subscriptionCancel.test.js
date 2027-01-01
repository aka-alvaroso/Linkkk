require('./setup');

// The Stripe library is replaced, so no real call can leave these tests
const mockSubscriptions = {};
jest.mock('stripe', () =>
  function MockStripe() {
    return { subscriptions: mockSubscriptions };
  }
);

const request = require('supertest');
const { app, prisma, createTestUser } = require('./helpers');
const config = require('../v2/config/environment');
const auditLog = require('../v2/services/auditLog');

const DAY = 24 * 60 * 60 * 1000;
const originalEnv = { ...config.env };
const originalKey = config.stripe.secretKey;

let user;
let token;
let update;
let retrieve;

const setUp = async (subscription) => {
  const name = `sub_${Math.random().toString(36).slice(2, 10)}`;
  const created = await createTestUser(name, `${name}@example.com`);
  user = await prisma.user.update({
    where: { id: created.user.id },
    data: {
      role: 'PRO',
      ...(subscription && { subscription: { create: subscription } }),
    },
  });
  token = created.token;
};

const active = {
  status: 'ACTIVE',
  currentPeriodEnd: new Date(Date.now() + 20 * DAY),
  cancelAtPeriodEnd: false,
};
const billed = () => ({ ...active, stripeSubscriptionId: `sub_test_${Math.random().toString(36).slice(2)}` });

const cancel = () => request(app).post('/subscription/cancel').set('Cookie', `token=${token}`);
const saved = () => prisma.subscription.findUnique({ where: { userId: user.id } });
const role = async () => (await prisma.user.findUnique({ where: { id: user.id } })).role;
const audits = () => prisma.auditLog.count({ where: { userId: user.id, eventType: 'SUBSCRIPTION_CANCELED' } });
const invalid = (message, code) =>
  Object.assign(new Error(message), { type: 'StripeInvalidRequestError', code });
const missing = () => invalid('No such subscription', 'resource_missing');

const expectNothingChanged = async () => {
  const subscription = await saved();
  expect(subscription.cancelAtPeriodEnd).toBe(false);
  expect(subscription.status).toBe('ACTIVE');
  expect(await role()).toBe('PRO');
  expect(await audits()).toBe(0);
};

beforeEach(() => {
  config.env.isDevelopment = false;
  config.env.isProduction = true;
  update = jest.fn();
  retrieve = jest.fn();
  config.stripe.secretKey = 'sk_test_dummy';
  Object.assign(mockSubscriptions, { update, retrieve });
});

afterEach(() => {
  Object.assign(config.env, originalEnv);
  config.stripe.secretKey = originalKey;
});

describe('POST /subscription/cancel', () => {
  it('tells Stripe not to renew before saving anything', async () => {
    await setUp(billed());
    let savedDuringCall;
    update.mockImplementation(async () => {
      savedDuringCall = (await saved()).cancelAtPeriodEnd;
      return { status: 'active', cancel_at_period_end: true };
    });
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(res.body.data.cancelAtPeriodEnd).toBe(true);
    const subscription = await saved();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0].slice(0, 2)).toEqual([
      subscription.stripeSubscriptionId,
      { cancel_at_period_end: true },
    ]);
    expect(savedDuringCall).toBe(false);
    expect(subscription.cancelAtPeriodEnd).toBe(true);
    // Still PRO until the paid period ends
    expect(await role()).toBe('PRO');
    expect(await audits()).toBe(1);
  });

  it('changes nothing and answers with an error when Stripe fails', async () => {
    await setUp(billed());
    update.mockRejectedValue(Object.assign(new Error('secret detail'), { type: 'StripeConnectionError' }));
    const res = await cancel();
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('SUBSCRIPTION_CANCEL_FAILED');
    expect(JSON.stringify(res.body)).not.toContain('secret detail');
    await expectNothingChanged();
  });

  it('changes nothing when Stripe answers but the renewal is still on', async () => {
    await setUp(billed());
    update.mockResolvedValue({ status: 'active', cancel_at_period_end: false });
    expect((await cancel()).status).toBe(502);
    await expectNothingChanged();
  });

  it.each([
    ['not found', () => missing()],
    ['not editable', () => invalid('A canceled subscription can only update its metadata')],
  ])('accepts a subscription Stripe had already canceled (%s)', async (_name, refusal) => {
    await setUp(billed());
    update.mockRejectedValue(refusal());
    retrieve.mockResolvedValue({ status: 'canceled', cancel_at_period_end: false });
    expect((await cancel()).status).toBe(200);
    expect((await saved()).cancelAtPeriodEnd).toBe(true);
    expect(await role()).toBe('PRO');
  });

  it('changes nothing when the subscription does not exist in Stripe', async () => {
    await setUp(billed());
    update.mockRejectedValue(missing());
    retrieve.mockRejectedValue(missing());
    const res = await cancel();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SUBSCRIPTION_NOT_IN_STRIPE');
    await expectNothingChanged();
  });

  it('changes nothing when Stripe cannot confirm what happened', async () => {
    await setUp(billed());
    update.mockRejectedValue(missing());
    retrieve.mockRejectedValue(new Error('timeout'));
    expect((await cancel()).status).toBe(502);
    await expectNothingChanged();
  });

  it('can be repeated: tells Stripe again even if it was already marked here', async () => {
    await setUp({ ...billed(), cancelAtPeriodEnd: true });
    update.mockResolvedValue({ status: 'active', cancel_at_period_end: true });
    expect((await cancel()).status).toBe(200);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('does not call Stripe for a PRO plan that is not billed', async () => {
    await setUp(active);
    const res = await cancel();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SUBSCRIPTION_NOT_BILLED');
    expect(update).not.toHaveBeenCalled();
    await expectNothingChanged();
  });

  it('answers well when only the history entry fails', async () => {
    await setUp(billed());
    update.mockResolvedValue({ status: 'active', cancel_at_period_end: true });
    jest.spyOn(auditLog, 'logSubscriptionCanceled').mockRejectedValue(new Error('down'));
    expect((await cancel()).status).toBe(200);
    expect((await saved()).cancelAtPeriodEnd).toBe(true);
  });

  it('still refuses people without a plan or a subscription', async () => {
    await setUp(null);
    expect((await cancel()).body.code).toBe('NO_SUBSCRIPTION');
    await prisma.user.update({ where: { id: user.id }, data: { role: 'STANDARD' } });
    expect((await cancel()).body.code).toBe('NOT_PRO_USER');
    expect(update).not.toHaveBeenCalled();
  });
});

describe('DELETE /user', () => {
  const removeAccount = () =>
    request(app).delete('/user').set('Cookie', `token=${token}`).send({ currentPassword: 'Test123!' });
  let stop;

  beforeEach(async () => {
    stop = jest.fn().mockResolvedValue({ status: 'canceled' });
    mockSubscriptions.cancel = stop;
    await setUp(billed());
  });

  it('stops the billing with a time limit', async () => {
    const { stripeSubscriptionId } = await saved();
    expect((await removeAccount()).status).toBe(200);
    expect(stop).toHaveBeenCalledWith(
      stripeSubscriptionId,
      { invoice_now: false, prorate: false },
      { timeout: 10000, maxNetworkRetries: 1 }
    );
  });

  it('deletes it if Stripe does not know the subscription', async () => {
    stop.mockRejectedValue(missing());
    expect((await removeAccount()).status).toBe(200);
  });

  it('changes nothing if Stripe does not answer', async () => {
    stop.mockRejectedValue(Object.assign(new Error('timeout'), { type: 'StripeConnectionError' }));
    expect((await removeAccount()).status).toBe(500);
    await expectNothingChanged();
  });
});
