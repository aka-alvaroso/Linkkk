require('./setup');

// Only the calls to Stripe are replaced: the signature check is the real one
const mockSubscriptions = {};
jest.mock('stripe', () => {
  const { webhooks } = jest.requireActual('stripe');
  return function MockStripe() {
    return { webhooks, subscriptions: mockSubscriptions };
  };
});
// Plain functions, because jest resets its own mocks before each test
jest.mock('../v2/services/telegramService', () => {
  const real = jest.requireActual('../v2/services/telegramService');
  return Object.fromEntries(Object.keys(real).map((name) => [name, async () => ({ success: true })]));
});

const request = require('supertest');
const { webhooks } = jest.requireActual('stripe');
const { app, prisma, createTestUser } = require('./helpers');
const config = require('../v2/config/environment');

const DAY = 24 * 60 * 60;
const SECRET = 'whsec_only_for_tests';
const now = () => Math.floor(Date.now() / 1000);
const periodEnd = now() + 30 * DAY;
const originalEnv = { ...config.env };
const originalStripe = { ...config.stripe };

let user;
let ids;
let retrieve;

beforeEach(async () => {
  Object.assign(config.env, { isDevelopment: false, isProduction: true });
  Object.assign(config.stripe, { secretKey: 'sk_test_dummy', webhookSecret: SECRET });
  retrieve = jest.fn(async (id) => ({
    id,
    status: 'active',
    current_period_end: periodEnd,
    items: { data: [{ price: { id: 'price_test', unit_amount: 500 } }] },
  }));
  mockSubscriptions.retrieve = retrieve;

  const unique = Math.random().toString(36).slice(2, 12);
  ids = { event: `evt_${unique}`, customer: `cus_${unique}`, subscription: `sub_${unique}` };
  ({ user } = await createTestUser(`hook_${unique}`, `hook_${unique}@example.com`));
});

afterEach(async () => {
  Object.assign(config.env, originalEnv);
  Object.assign(config.stripe, originalStripe);
  await prisma.stripeEvent.deleteMany({ where: { stripeEventId: ids.event } });
  await prisma.user.delete({ where: { id: user.id } });
});

const event = (type, object) =>
  JSON.stringify({ id: ids.event, object: 'event', type, data: { object } });
const paid = () =>
  event('checkout.session.completed', {
    id: 'cs_test',
    customer: ids.customer,
    subscription: ids.subscription,
    metadata: { userId: String(user.id) },
  });

const sign = (payload, options) => webhooks.generateTestHeaderString({ payload, secret: SECRET, ...options });
const send = (body, signature = sign(body)) => {
  const req = request(app).post('/subscription/webhook').set('Content-Type', 'application/json');
  if (signature) req.set('Stripe-Signature', signature);
  return req.send(body);
};

const subscribe = (status = 'ACTIVE') =>
  prisma.user.update({
    where: { id: user.id },
    data: {
      role: 'PRO',
      subscription: {
        create: {
          status,
          stripeCustomerId: ids.customer,
          stripeSubscriptionId: ids.subscription,
          currentPeriodEnd: new Date((now() + DAY) * 1000),
        },
      },
    },
  });
const saved = () => prisma.user.findUnique({ where: { id: user.id }, include: { subscription: true } });
const savedEvent = () => prisma.stripeEvent.findUnique({ where: { stripeEventId: ids.event } });
const audits = () => prisma.auditLog.count({ where: { userId: user.id } });

describe('Stripe webhook with a valid signature', () => {
  it('turns on PRO when the payment is completed', async () => {
    const res = await send(paid());
    expect(res.status).toBe(200);
    const { role, subscription } = await saved();
    expect(role).toBe('PRO');
    expect(subscription).toMatchObject({
      status: 'ACTIVE',
      stripeCustomerId: ids.customer,
      stripeSubscriptionId: ids.subscription,
      stripePriceId: 'price_test',
      currentPeriodEnd: new Date(periodEnd * 1000),
      cancelAtPeriodEnd: false,
    });
    expect((await savedEvent()).status).toBe('PROCESSED');
  });

  it('keeps PRO until the end of the period when it will not renew', async () => {
    await subscribe();
    const res = await send(event('customer.subscription.updated', {
      id: ids.subscription,
      customer: ids.customer,
      status: 'active',
      cancel_at_period_end: true,
      current_period_end: periodEnd,
    }));
    expect(res.status).toBe(200);
    const { role, subscription } = await saved();
    expect(role).toBe('PRO');
    expect(subscription).toMatchObject({ status: 'ACTIVE', cancelAtPeriodEnd: true });
  });

  it('turns off PRO when the subscription ends', async () => {
    await subscribe();
    const res = await send(event('customer.subscription.deleted', { id: ids.subscription }));
    expect(res.status).toBe(200);
    const { role, subscription } = await saved();
    expect(role).toBe('STANDARD');
    expect(subscription.status).toBe('CANCELED');
  });

  it('notes a failed payment without turning off PRO', async () => {
    await subscribe();
    const res = await send(event('invoice.payment_failed', {
      id: 'in_test',
      customer: ids.customer,
      subscription: ids.subscription,
      amount_due: 500,
      attempt_count: 1,
    }));
    expect(res.status).toBe(200);
    const { role, subscription } = await saved();
    expect(role).toBe('PRO');
    expect(subscription.status).toBe('PAST_DUE');
  });

  it('extends the period when the renewal is paid', async () => {
    await subscribe();
    const res = await send(event('invoice.payment_succeeded', {
      id: 'in_test',
      customer: ids.customer,
      subscription: ids.subscription,
      amount_paid: 500,
    }));
    expect(res.status).toBe(200);
    expect((await saved()).subscription).toMatchObject({
      status: 'ACTIVE',
      currentPeriodEnd: new Date(periodEnd * 1000),
    });
  });
});

describe('Stripe webhook that does not come from Stripe', () => {
  const expectIgnored = async (res) => {
    expect(res.status).toBe(400);
    const { role, subscription } = await saved();
    expect(role).toBe('STANDARD');
    expect(subscription).toBeNull();
    expect(await savedEvent()).toBeNull();
    expect(retrieve).not.toHaveBeenCalled();
  };

  it('rejects a notice without signature', async () => {
    await expectIgnored(await send(paid(), null));
  });

  it('rejects a signature made with another key', async () => {
    const body = paid();
    await expectIgnored(await send(body, sign(body, { secret: 'whsec_someone_else' })));
  });

  it('rejects a notice changed after it was signed', async () => {
    const genuine = paid();
    const changed = genuine.replace('cs_test', 'cs_fake');
    expect(changed).not.toBe(genuine);
    await expectIgnored(await send(changed, sign(genuine)));
  });

  it('rejects a genuine notice sent again much later', async () => {
    const body = paid();
    await expectIgnored(await send(body, sign(body, { timestamp: now() - 60 * 60 })));
  });

  it('rejects everything if the server has no key to check with', async () => {
    config.stripe.webhookSecret = undefined;
    await expectIgnored(await send(paid()));
  });
});

describe('Repeated Stripe webhook', () => {
  it('does the work only once', async () => {
    const body = paid();
    expect((await send(body)).body).toEqual({ received: true });
    const before = await saved();
    const auditsBefore = await audits();
    expect(auditsBefore).toBe(1);

    const again = await send(body);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ received: true, alreadyProcessed: true });
    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(await audits()).toBe(auditsBefore);
    expect(await saved()).toEqual(before);
  });

  it('does not bring PRO back if the payment notice is repeated after it ended', async () => {
    const body = paid();
    await send(body);
    await prisma.user.update({
      where: { id: user.id },
      data: { role: 'STANDARD', subscription: { update: { status: 'CANCELED' } } },
    });
    expect((await send(body)).body.alreadyProcessed).toBe(true);
    const { role, subscription } = await saved();
    expect(role).toBe('STANDARD');
    expect(subscription.status).toBe('CANCELED');
  });
});
