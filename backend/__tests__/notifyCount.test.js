/**
 * Rules that only notify count clicks and QR scans together, without going off
 * all at once for the scans that links already had.
 */

jest.mock('../v2/services/emailService', () => ({
  ...jest.requireActual('../v2/services/emailService'),
  sendRuleNotificationEmail: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { app, createTestUser, createTestLink, prisma } = require('./helpers');
const { sendRuleNotificationEmail } = require('../v2/services/emailService');

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36';
const MIGRATION = fs.readFileSync(
  path.join(__dirname, '../v2/prisma/migrations/20270101000100_rules_count_scans/migration.sql'),
  'utf8'
);
const MARK_OLD_RULES = MIGRATION.slice(MIGRATION.indexOf('UPDATE "LinkRule"'));

const notify = { actionType: 'notify', actionSettings: { sendEmail: true } };
const visits = (operator, value) => ({ field: 'access_count', operator, value });
const notifyWhen = (operator, value, extra = {}) => ({
  ...notify,
  conditions: { create: [visits(operator, value)] },
  ...extra,
});

describe('Notifications by number of visits', () => {
  let owner;
  let token;

  beforeAll(async () => {
    ({ user: owner, token } = await createTestUser('test_notify_count', 'notify_count@test.com'));
  });

  beforeEach(() => sendRuleNotificationEmail.mockReset().mockResolvedValue(undefined));

  const createLink = async (rule, clicks = 0, scans = 0) => {
    const link = await createTestLink(owner.id, null, 'https://example.com/offer');
    return prisma.link.update({
      where: { id: link.id },
      data: { accessCount: clicks, scanCount: scans, rules: { create: [].concat(rule) } },
      include: { rules: { include: { conditions: true } } },
    });
  };

  let visitor = 0;
  const visit = async (link, kind) => {
    const response = await request(app)
      .get(`/r/${link.shortUrl}${kind === 'scan' ? '?src=qr' : ''}`)
      .set('User-Agent', BROWSER_UA)
      .set('CF-Connecting-IP', `203.0.113.${visitor++ % 250}`);
    expect(response.headers.location).toBe('https://example.com/offer');
  };
  /** For each visit, whether it notified. */
  const notified = async (link, kinds) => {
    const results = [];
    for (const kind of kinds) {
      const before = sendRuleNotificationEmail.mock.calls.length;
      await visit(link, kind);
      results.push(sendRuleNotificationEmail.mock.calls.length > before);
    }
    return results;
  };
  const publish = () => prisma.$executeRawUnsafe(MARK_OLD_RULES);
  const countsScans = async (link) =>
    (await prisma.linkRule.findFirst({ where: { linkId: link.id } })).countsScans;

  it('adds clicks and scans', async () => {
    const link = await createLink(notifyWhen('equals', 2));
    expect(await notified(link, ['scan', 'click', 'scan', 'click'])).toEqual([false, false, true, false]);
  });

  it('adds them when the number has to be exceeded', async () => {
    const link = await createLink(notifyWhen('greater_than', 1));
    expect(await notified(link, ['scan', 'scan', 'scan', 'click'])).toEqual([false, false, true, true]);
  });

  it('reports the total', async () => {
    const link = await createLink(notifyWhen('equals', 7), 3, 4);
    await visit(link, 'scan');
    expect(sendRuleNotificationEmail.mock.calls[0][0].accessCount).toBe(8);
  });

  it('still counts clicks and scans apart on the link', async () => {
    const link = await createLink(notifyWhen('equals', 9));
    await notified(link, ['scan', 'click', 'scan']);
    expect(await prisma.link.findUnique({ where: { id: link.id } })).toMatchObject({
      accessCount: 1,
      scanCount: 2,
    });
  });

  describe('on links that already had scans', () => {
    it('does not go off for a number the earlier scans had already passed', async () => {
      const exact = await createLink(notifyWhen('equals', 100), 60, 80);
      const above = await createLink(notifyWhen('greater_than', 100), 60, 80);
      const below = await createLink(
        notifyWhen('less_than', 100, { elseActionType: 'notify', elseActionSettings: { sendEmail: true }, actionSettings: {} }),
        60,
        80
      );
      await publish();

      for (const link of [exact, above, below]) {
        expect(await notified(link, ['scan', 'click'])).toEqual([false, false]);
      }
    });

    it('goes off there once the clicks alone pass the number, as before', async () => {
      const link = await createLink(notifyWhen('greater_than', 100), 100, 80);
      await publish();
      expect(await notified(link, ['click', 'click'])).toEqual([false, true]);
    });

    it.each([
      ['one visit before', 99, 80, [false, true, false]],
      ['at the number', 100, 80, [true, false, false]],
    ])('still goes off at an exact number the earlier scans had already passed: %s', async (_, clicks, scans, expected) => {
      const link = await createLink(notifyWhen('equals', 100), clicks, scans);
      await publish();
      expect(await notified(link, ['click', 'click', 'click'])).toEqual(expected);
    });

    it.each([
      ['not reached yet', 60, 39, true],
      ['reached right now', 60, 40, true],
      ['passed by one', 60, 41, false],
      ['passed by the clicks too', 101, 0, true],
    ])('an exact number %s', async (_, clicks, scans, expected) => {
      const link = await createLink(notifyWhen('equals', 100), clicks, scans);
      await publish();
      expect(await countsScans(link)).toBe(expected);
    });

    it('the rules that already existed add the scans unless they are marked', async () => {
      const link = await createTestLink(owner.id);
      // Without naming the column, as the rules saved before it existed
      const [{ countsScans: byDefault }] = await prisma.$queryRaw`
        INSERT INTO "LinkRule" ("linkId", "actionType", "updatedAt")
        VALUES (${link.id}, 'block_access', now())
        RETURNING "countsScans"`;
      expect(byDefault).toBe(true);
      expect(MIGRATION).toMatch(/ADD COLUMN "countsScans" BOOLEAN NOT NULL DEFAULT true;/);
    });

    it('does the same when the link also has a limit', async () => {
      const limit = {
        priority: 9,
        conditions: { create: [visits('equals', 500)] },
        actionType: 'block_access',
        actionSettings: { reason: 'Limit' },
      };
      const link = await createLink([notifyWhen('greater_than', 100), limit], 60, 80);
      await publish();
      expect(await notified(link, ['scan', 'click'])).toEqual([false, false]);
    });

    it('includes the rules that are turned off', async () => {
      const link = await createLink(notifyWhen('greater_than', 100, { enabled: false }), 60, 80);
      await publish();
      expect(await countsScans(link)).toBe(false);
    });

    it.each([
      ['not reached yet', notifyWhen('greater_than', 200)],
      ['already passed by the clicks', notifyWhen('greater_than', 50)],
      ['in a rule that decides the destination', {
        ...notifyWhen('greater_than', 100),
        actionType: 'block_access',
        actionSettings: { reason: 'Limit' },
      }],
      ['in a rule whose alternative decides the destination', notifyWhen('greater_than', 100, {
        elseActionType: 'redirect',
        elseActionSettings: { url: '{{longUrl}}' },
      })],
    ])('adds the scans when the number is %s', async (_, rule) => {
      const link = await createLink(rule, 60, 80);
      await publish();
      expect(await countsScans(link)).toBe(true);
    });
  });

  describe('when the owner edits a rule that was left counting clicks', () => {
    const edit = async (link, body) => {
      const response = await request(app)
        .put(`/link/${link.shortUrl}/rules/${link.rules[0].id}`)
        .set('Cookie', [`token=${token}`])
        .send(body);
      expect(response.status).toBe(200);
    };

    it.each([
      ['a new number', { conditions: [visits('greater_than', 300)] }, true],
      ['the same number', { name: 'Same', conditions: [visits('greater_than', 100)] }, false],
      ['only the name', { name: 'Renamed' }, false],
    ])('with %s', async (_, body, expected) => {
      const link = await createLink(notifyWhen('greater_than', 100), 60, 80);
      await publish();
      await edit(link, body);
      expect(await countsScans(link)).toBe(expected);
    });

    it('sees all the visits as soon as it becomes a limit', async () => {
      const link = await createLink(notifyWhen('greater_than', 100), 60, 80);
      await publish();
      await edit(link, { action: { type: 'block_access', settings: { reason: 'Limit' } } });

      const response = await request(app).get(`/r/${link.shortUrl}`).set('User-Agent', BROWSER_UA);
      expect(response.headers.location).toContain('/blocked');
    });
  });
});
