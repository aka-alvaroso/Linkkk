require('./setup');

// Only the calls to Stripe are replaced: the signature check is the real one
const mockSubscriptions = {};
jest.mock('stripe', () => {
  const { webhooks } = jest.requireActual('stripe');
  return function MockStripe() {
    return { webhooks, subscriptions: mockSubscriptions };
  };
});
const mockMessages = [];
// Plain functions, because jest resets its own mocks before each test
jest.mock('../v2/services/telegramService', () => {
  const real = jest.requireActual('../v2/services/telegramService');
  return Object.fromEntries(Object.keys(real).map((name) => [name, async (...args) => {
    mockMessages.push([name, ...args]);
    return { success: true };
  }]));
});

const request = require('supertest');
const { webhooks } = jest.requireActual('stripe');
const { app, prisma, createTestUser } = require('./helpers');
const config = require('../v2/config/environment');
const { retryFailedEvents, syncExpiredSubscriptions, checkStuckEvents } = require('../v2/jobs/syncSubscriptions');

const DAY = 24 * 60 * 60;
const SECRET = 'whsec_only_for_tests';
const now = () => Math.floor(Date.now() / 1000);
const periodEnd = now() + 30 * DAY;
const originalEnv = { ...config.env };
const originalStripe = { ...config.stripe };

let user;
let ids;
let retrieve;
let inStripe;

// Stripe moved these two in 2025-03-31.basil. The notices arrive in the format
// of the webhook endpoint, which is not the one our own calls use.
// https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end
// https://docs.stripe.com/changelog/basil/2025-03-31/adds-new-parent-field-to-invoicing-objects
const PRICE = { id: 'price_test', unit_amount: 500 };
const FORMATS = {
  basil: {
    subscription: ({ current_period_end, ...rest }) => ({
      ...rest,
      items: { data: [{ price: PRICE, current_period_end }] },
    }),
    invoice: ({ subscription, ...rest }) => ({
      ...rest,
      parent: subscription
        ? {
            type: 'subscription_details',
            quote_details: null,
            subscription_details: { metadata: {}, subscription },
          }
        : null,
    }),
  },
  acacia: {
    subscription: (fields) => ({ ...fields, items: { data: [{ price: PRICE }] } }),
    invoice: ({ subscription = null, ...rest }) => ({ ...rest, subscription }),
  },
};
const eachFormat = describe.each(Object.entries(FORMATS));

beforeEach(async () => {
  mockMessages.length = 0;
  Object.assign(config.env, { isDevelopment: false, isProduction: true });
  Object.assign(config.stripe, { secretKey: 'sk_test_dummy', webhookSecret: SECRET });
  inStripe = { status: 'active', cancel_at_period_end: false, current_period_end: periodEnd };
  retrieve = jest.fn(async (id) => FORMATS.acacia.subscription({ id, ...inStripe }));
  mockSubscriptions.retrieve = retrieve;

  const unique = Math.random().toString(36).slice(2, 12);
  ids = { event: `evt_${unique}`, customer: `cus_${unique}`, subscription: `sub_${unique}` };
  ({ user } = await createTestUser(`hook_${unique}`, `hook_${unique}@example.com`));
});

afterEach(async () => {
  Object.assign(config.env, originalEnv);
  Object.assign(config.stripe, originalStripe);
  await prisma.stripeEvent.deleteMany({});
  await prisma.user.delete({ where: { id: user.id } });
});

const event = (type, object, id = ids.event) =>
  JSON.stringify({ id, object: 'event', type, data: { object } });
const paid = (session) =>
  event('checkout.session.completed', {
    id: 'cs_test',
    customer: ids.customer,
    subscription: ids.subscription,
    metadata: { userId: String(user.id) },
    ...session,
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
const audits = (eventType) => prisma.auditLog.count({ where: { userId: user.id, eventType } });
const date = (seconds) => new Date(seconds * 1000);
const messages = (name) => mockMessages.filter(([sent]) => sent === name);
const endSubscription = () =>
  prisma.user.update({
    where: { id: user.id },
    data: { role: 'STANDARD', subscription: { update: { status: 'CANCELED' } } },
  });
const failStripe = () => retrieve.mockRejectedValueOnce(new Error('Stripe is down'));

eachFormat('Stripe webhook in %s format', (_name, format) => {
  const invoice = (fields) =>
    format.invoice({
      id: 'in_test',
      customer: ids.customer,
      subscription: ids.subscription,
      currency: 'eur',
      amount_due: 500,
      amount_paid: 500,
      attempt_count: 1,
      ...fields,
    });
  const subscription = (fields) =>
    format.subscription({ id: ids.subscription, customer: ids.customer, ...inStripe, ...fields });
  const invoiceEvent = (type, fields, id) => event(`invoice.${type}`, invoice(fields), id);

  beforeEach(() => {
    retrieve.mockImplementation(async (id) => format.subscription({ id, ...inStripe }));
  });

  it('turns on PRO when the payment is completed', async () => {
    const res = await send(paid());
    expect(res.status).toBe(200);
    const { role, subscription: stored } = await saved();
    expect(role).toBe('PRO');
    expect(stored).toMatchObject({
      status: 'ACTIVE',
      stripeCustomerId: ids.customer,
      stripeSubscriptionId: ids.subscription,
      stripePriceId: 'price_test',
      currentPeriodEnd: date(periodEnd),
      cancelAtPeriodEnd: false,
    });
    expect(await savedEvent()).toMatchObject({ status: 'PROCESSED', error: null });
  });

  it('keeps PRO until the end of the period when it will not renew', async () => {
    await subscribe();
    inStripe.cancel_at_period_end = true;
    const res = await send(event('customer.subscription.updated', subscription()));
    expect(res.status).toBe(200);
    const { role, subscription: stored } = await saved();
    expect(role).toBe('PRO');
    expect(stored).toMatchObject({
      status: 'ACTIVE',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: date(periodEnd),
    });
  });

  it('turns off PRO when the subscription ends', async () => {
    await subscribe();
    const res = await send(event('customer.subscription.deleted', subscription({ status: 'canceled' })));
    expect(res.status).toBe(200);
    const { role, subscription: stored } = await saved();
    expect(role).toBe('STANDARD');
    expect(stored.status).toBe('CANCELED');
  });

  it('notes a failed payment without turning off PRO', async () => {
    await subscribe();
    inStripe.status = 'past_due';
    const res = await send(invoiceEvent('payment_failed'));
    expect(res.status).toBe(200);
    const { role, subscription: stored } = await saved();
    expect(role).toBe('PRO');
    expect(stored.status).toBe('PAST_DUE');
    expect(await audits('PAYMENT_FAILED')).toBe(1);
  });

  it('extends the period when the renewal is paid', async () => {
    await subscribe();
    const res = await send(invoiceEvent('payment_succeeded'));
    expect(res.status).toBe(200);
    expect((await saved()).subscription).toMatchObject({
      status: 'ACTIVE',
      currentPeriodEnd: date(periodEnd),
    });
    expect(await audits('PAYMENT_SUCCEEDED')).toBe(0);
  });

  it('goes back to normal, and notes it, when a failed payment is finally paid', async () => {
    await subscribe('PAST_DUE');
    const res = await send(invoiceEvent('payment_succeeded'));
    expect(res.status).toBe(200);
    expect((await saved()).subscription).toMatchObject({
      status: 'ACTIVE',
      currentPeriodEnd: date(periodEnd),
    });
    expect(await audits('PAYMENT_SUCCEEDED')).toBe(1);
  });

  it('notes the recovered payment even if the subscription notice arrives first', async () => {
    await subscribe();
    inStripe.status = 'past_due';
    await send(invoiceEvent('payment_failed', {}, `${ids.event}_1`));
    inStripe.status = 'active';
    await send(event('customer.subscription.updated', subscription(), `${ids.event}_2`));
    expect((await saved()).subscription.status).toBe('ACTIVE');
    expect((await send(invoiceEvent('payment_succeeded', {}, `${ids.event}_3`))).status).toBe(200);
    expect(await audits('PAYMENT_SUCCEEDED')).toBe(1);
  });

  it.each(['payment_failed', 'payment_succeeded'])(
    'changes nobody with %s if it cannot tell whose it is, and records it',
    async (type) => {
      await subscribe();
      const before = await saved();
      inStripe.status = 'past_due';

      for (const [i, subscriptionId] of [undefined, 'sub_unknown'].entries()) {
        const id = `${ids.event}_${i}`;
        const res = await send(invoiceEvent(type, { customer: 'cus_other', subscription: subscriptionId }, id));
        expect(res.status).toBe(200);
        const record = await prisma.stripeEvent.findUnique({ where: { stripeEventId: id } });
        expect(record.status).toBe('PROCESSED');
        expect(record.error).toMatch(/^Nothing changed: /);
      }
      expect(await saved()).toEqual(before);
      expect(await audits()).toBe(0);
    }
  );

  it('updates a period that ended without any notice arriving', async () => {
    await subscribe();
    await prisma.subscription.update({
      where: { userId: user.id },
      data: { currentPeriodEnd: date(now() - DAY) },
    });
    const result = await syncExpiredSubscriptions();
    expect(result.errors).toBe(0);
    const { role, subscription: stored } = await saved();
    expect(role).toBe('PRO');
    expect(stored).toMatchObject({ status: 'ACTIVE', currentPeriodEnd: date(periodEnd) });
  });
});

describe('Stripe webhook about a purchase', () => {
  const expectNobodyChanged = async (body) => {
    await send(body).expect(200);
    expect(await saved()).toMatchObject({ role: 'STANDARD', subscription: null });
    expect((await savedEvent()).error).toMatch(/^Nothing changed: /);
  };

  it.each([
    ['says no user', { metadata: {} }],
    ['says a user that is not a number', { metadata: { userId: '1 or more' } }],
    ['says a user that does not exist', { metadata: { userId: '2147483647' } }],
    ['is not a subscription', { subscription: null }],
  ])('changes nobody if it %s', async (_case, session) => {
    await expectNobodyChanged(paid(session));
  });

  it('warns us, without personal data, when nobody gets what was paid', async () => {
    await send(paid({
      metadata: {},
      customer_email: 'buyer@example.com',
      customer_details: { email: 'buyer@example.com', name: 'Buyer Name' },
    })).expect(200);

    const warnings = messages('notifyError').map(([, error, context]) => error.message + JSON.stringify(context));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('cs_test');
    expect(warnings[0]).not.toMatch(/buyer|cus_/i);
  });

  it('does not warn about a purchase that is someone\'s', async () => {
    await send(paid()).expect(200);
    expect(messages('notifyError')).toHaveLength(0);
  });

  it('does not turn on PRO if the subscription has already ended', async () => {
    inStripe.status = 'canceled';
    await expectNobodyChanged(paid());
  });
});

describe('Stripe webhook that arrives late', () => {
  it('uses what Stripe says now, not what the notice said', async () => {
    await subscribe();
    await prisma.user.update({
      where: { id: user.id },
      data: { role: 'STANDARD', subscription: { update: { status: 'CANCELED' } } },
    });
    inStripe.status = 'canceled';
    await send(event('customer.subscription.updated', {
      id: ids.subscription,
      status: 'active',
      cancel_at_period_end: false,
      current_period_end: periodEnd,
    })).expect(200);
    expect((await saved()).subscription.status).toBe('CANCELED');
  });

  it('does not mark as unpaid something already paid', async () => {
    await subscribe();
    await send(event('invoice.payment_failed', FORMATS.basil.invoice({
      id: 'in_test',
      customer: ids.customer,
      subscription: ids.subscription,
    }))).expect(200);
    expect((await saved()).subscription.status).toBe('ACTIVE');
  });
});

describe('Subscription that has ended in Stripe', () => {
  const late = (type) =>
    type.startsWith('invoice')
      ? event(type, FORMATS.basil.invoice({ id: 'in_test', subscription: ids.subscription, amount_due: 500, amount_paid: 500 }))
      : event(type, { id: ids.subscription });
  const expectEnded = async () => {
    const { role, subscription } = await saved();
    expect(role).toBe('STANDARD');
    expect(subscription.status).toBe('CANCELED');
  };

  describe.each(['canceled', 'incomplete_expired'])('as %s', (status) => {
    beforeEach(() => {
      inStripe.status = status;
    });

    it.each(['customer.subscription.updated', 'invoice.payment_failed', 'invoice.payment_succeeded'])(
      'turns off PRO with %s, without waiting for the last notice',
      async (type) => {
        await subscribe('PAST_DUE');
        await send(late(type)).expect(200);
        await expectEnded();
        expect(await audits('SUBSCRIPTION_DOWNGRADED')).toBe(1);

        // The last notice has nothing left to do
        await send(event('customer.subscription.deleted', { id: ids.subscription }, `${ids.event}_2`)).expect(200);
        await expectEnded();
        expect(await audits('SUBSCRIPTION_DOWNGRADED')).toBe(1);
      }
    );

    it.each(['ACTIVE', 'CANCELED'])('turns off PRO in the periodic check if it was saved as %s', async (stored) => {
      await subscribe(stored);
      if (stored === 'ACTIVE') {
        await prisma.subscription.update({
          where: { userId: user.id },
          data: { currentPeriodEnd: date(now() - DAY) },
        });
      }
      expect(await syncExpiredSubscriptions()).toMatchObject({ checked: 1, downgraded: 1, errors: 0 });
      await expectEnded();
      // And does not look at it again
      expect(await syncExpiredSubscriptions()).toMatchObject({ checked: 0 });
    });
  });

  it('keeps links and rules, and only the visits of the free plan', async () => {
    await subscribe('PAST_DUE');
    const link = await prisma.link.create({
      data: {
        userId: user.id,
        shortUrl: ids.customer,
        longUrl: 'https://example.com',
        rules: { create: Array.from({ length: 5 }, () => ({ actionType: 'block_access', actionSettings: {} })) },
      },
    });
    const visit = { linkId: link.id, ip: '203.0.113.1', userAgent: 'x', country: 'ES', isVPN: false, isBot: false };
    await prisma.access.createMany({
      data: [
        { ...visit, createdAt: date(now() - 29 * DAY) },
        { ...visit, createdAt: date(now() - 31 * DAY) },
      ],
    });

    inStripe.status = 'canceled';
    await send(late('invoice.payment_failed')).expect(200);
    await expectEnded();
    expect(await prisma.linkRule.count({ where: { linkId: link.id } })).toBe(5);
    expect(await prisma.access.count({ where: { linkId: link.id } })).toBe(1);
  });

  it('keeps PRO in the periodic check if Stripe says that it goes on', async () => {
    await subscribe('CANCELED');
    await syncExpiredSubscriptions();
    const { role, subscription } = await saved();
    expect(role).toBe('PRO');
    expect(subscription.status).toBe('ACTIVE');
  });

  describe.each(['ACTIVE', 'CANCELED'])('the periodic check of one saved as %s', (stored) => {
    beforeEach(async () => {
      await subscribe(stored);
      await prisma.subscription.update({
        where: { userId: user.id },
        data: { currentPeriodEnd: date(now() - DAY) },
      });
    });

    it.each([
      ['does not know it', { type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 404 }],
      ['fails', { type: 'StripeAPIError', statusCode: 500 }],
      ['does not answer', { type: 'StripeConnectionError' }],
    ])('leaves everything as it was if Stripe %s', async (_name, error) => {
      const before = await saved();
      retrieve.mockRejectedValue(Object.assign(new Error('from Stripe'), error));
      expect(await syncExpiredSubscriptions()).toMatchObject({ checked: 1, downgraded: 0, errors: 1 });
      expect(await saved()).toEqual(before);
      expect(before.role).toBe('PRO');
    });

    it('asks Stripe with a time limit', async () => {
      await syncExpiredSubscriptions();
      expect(retrieve).toHaveBeenCalledWith(ids.subscription, {}, { timeout: 10000, maxNetworkRetries: 1 });
    });
  });
});

describe('Something that changes while Stripe is being asked', () => {
  const whileAsking = (change) =>
    retrieve.mockImplementationOnce(async (id) => {
      const before = FORMATS.acacia.subscription({ id, ...inStripe });
      await change();
      return before;
    });
  const updated = () => event('customer.subscription.updated', { id: ids.subscription });

  it('does not bring back a subscription that ended meanwhile', async () => {
    await subscribe();
    whileAsking(async () => {
      inStripe.status = 'canceled';
      await endSubscription();
    });
    await send(updated()).expect(200);
    expect((await saved()).subscription.status).toBe('CANCELED');
  });

  it('does not forget that the person has just canceled', async () => {
    await subscribe();
    whileAsking(async () => {
      inStripe.cancel_at_period_end = true;
      await prisma.subscription.update({ where: { userId: user.id }, data: { cancelAtPeriodEnd: true } });
    });
    await send(updated()).expect(200);
    expect((await saved()).subscription.cancelAtPeriodEnd).toBe(true);
  });

  const buyAgain = () =>
    prisma.subscription.update({
      where: { userId: user.id },
      data: { stripeSubscriptionId: `${ids.subscription}_new`, status: 'ACTIVE' },
    });
  const expectStillPro = async () => {
    const { role, subscription } = await saved();
    expect(role).toBe('PRO');
    expect(subscription).toMatchObject({ stripeSubscriptionId: `${ids.subscription}_new`, status: 'ACTIVE' });
  };

  it('does not turn off PRO if there is a new subscription by then', async () => {
    await subscribe();
    inStripe.status = 'canceled';
    whileAsking(buyAgain);
    await send(updated()).expect(200);
    await expectStillPro();
  });

  it('does not turn it off in the periodic check either', async () => {
    await subscribe('CANCELED');
    inStripe.status = 'canceled';
    whileAsking(buyAgain);
    await syncExpiredSubscriptions();
    await expectStillPro();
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

  it('is processed only once when it arrives several times at the same time', async () => {
    const body = paid();
    retrieve.mockImplementation(async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return FORMATS.acacia.subscription({ id, ...inStripe });
    });
    const answers = await Promise.all(Array.from({ length: 6 }, () => send(body)));
    const done = answers.filter(({ status }) => status === 200);
    expect(done.filter(({ body: answer }) => !answer.alreadyProcessed)).toHaveLength(1);
    for (const { status } of answers) expect([200, 409]).toContain(status);

    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(await audits()).toBe(1);
    expect((await saved()).role).toBe('PRO');
    expect((await savedEvent()).status).toBe('PROCESSED');
    expect((await send(body)).body.alreadyProcessed).toBe(true);
  });
});

describe('Stripe webhook still being processed', () => {
  it('does not tell Stripe that it is done', async () => {
    const body = paid();
    let repeated;
    retrieve.mockImplementationOnce(async (id) => {
      repeated = await send(body);
      return FORMATS.acacia.subscription({ id, ...inStripe });
    });
    expect((await send(body)).body).toEqual({ received: true });
    expect(repeated.status).toBe(409);
    expect(repeated.body.alreadyProcessed).toBeUndefined();
  });

  it('asks Stripe with a time limit', async () => {
    await send(paid()).expect(200);
    expect(retrieve).toHaveBeenCalledWith(ids.subscription, {}, { timeout: 10000, maxNetworkRetries: 1 });
  });

  const stuckFor = (minutes, fields) =>
    prisma.stripeEvent.create({
      data: {
        stripeEventId: ids.event,
        type: 'checkout.session.completed',
        payload: JSON.parse(paid()),
        status: 'PROCESSING',
        attempts: 1,
        lastAttemptAt: date(now() - minutes * 60),
        ...fields,
      },
    });

  it.each(['PROCESSING', 'PENDING'])('is released by the periodic check when it gets stuck as %s', async (status) => {
    await stuckFor(31, { status });
    await checkStuckEvents();
    expect((await savedEvent()).status).toBe('FAILED');
    await retryFailedEvents();
    expect((await saved()).role).toBe('PRO');
  });

  it('is left alone while it may still finish', async () => {
    await stuckFor(29);
    await checkStuckEvents();
    expect((await savedEvent()).status).toBe('PROCESSING');
  });

  it('warns us if it got stuck in its last attempt', async () => {
    await stuckFor(31, { attempts: 3 });
    await checkStuckEvents();
    await checkStuckEvents();
    expect((await savedEvent()).status).toBe('DEAD_LETTER');
    expect(messages('notifyDeadLetter')).toHaveLength(1);
  });
});

describe('Stripe webhook that fails', () => {
  it('warns us once when it has failed three times', async () => {
    const body = paid();
    for (const expected of [0, 0, 1, 1, 1]) {
      failStripe();
      await send(body).expect(500);
      await new Promise(setImmediate);
      expect(messages('notifyDeadLetter')).toHaveLength(expected);
    }
    expect(messages('notifyDeadLetter')[0]).toEqual([
      'notifyDeadLetter', 'checkout.session.completed', ids.event, 'Stripe is down',
    ]);
    expect((await savedEvent()).status).toBe('DEAD_LETTER');
    expect(await retryFailedEvents()).toMatchObject({ retried: 0 });
  });

  it('warns us too when the last attempt is ours', async () => {
    failStripe();
    await send(paid()).expect(500);
    for (let i = 0; i < 2; i++) {
      failStripe();
      await retryFailedEvents();
    }
    expect(messages('notifyDeadLetter')).toHaveLength(1);
  });

  it('asks Stripe to repeat it, and does the work when it is repeated', async () => {
    failStripe();
    const body = paid();
    expect((await send(body)).status).toBe(500);
    expect(await savedEvent()).toMatchObject({ status: 'FAILED', error: 'Stripe is down', attempts: 1 });
    expect((await saved()).role).toBe('STANDARD');

    const again = await send(body);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ received: true });
    expect((await saved()).role).toBe('PRO');
    expect(await savedEvent()).toMatchObject({ status: 'PROCESSED', error: null, attempts: 2 });
  });

  it('can still be repeated by Stripe after our own retries gave up', async () => {
    const body = paid();
    failStripe();
    await send(body).expect(500);
    failStripe();
    await retryFailedEvents();
    failStripe();
    await retryFailedEvents();
    expect((await savedEvent()).status).toBe('DEAD_LETTER');

    await send(body).expect(200);
    expect((await saved()).role).toBe('PRO');
  });

  it('is done by our own retry without waiting for Stripe', async () => {
    failStripe();
    await send(paid()).expect(500);
    expect(await retryFailedEvents()).toMatchObject({ retried: 1, succeeded: 1 });
    expect((await saved()).role).toBe('PRO');
    expect((await savedEvent()).status).toBe('PROCESSED');
  });

  it('is done once if both retries happen at the same time', async () => {
    const body = paid();
    failStripe();
    await send(body).expect(500);
    await Promise.all([retryFailedEvents(), send(body), retryFailedEvents()]);
    expect(await audits()).toBe(1);
    expect((await savedEvent()).status).toBe('PROCESSED');
  });

  it('does not tell Stripe that it is done if it could not be recorded', async () => {
    const body = paid();
    const down = jest.spyOn(prisma.stripeEvent, 'createMany').mockRejectedValue(new Error('Database is down'));
    await send(body).expect(500);
    down.mockRestore();
    expect((await saved()).role).toBe('STANDARD');
    await send(body).expect(200);
    expect((await saved()).role).toBe('PRO');
  });
});
