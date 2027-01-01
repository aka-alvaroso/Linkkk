const mockSend = jest.fn();
jest.mock('resend', () => ({ Resend: function Resend() { return { emails: { send: mockSend } }; } }));
jest.mock('../../v2/config/environment', () => ({
  ...jest.requireActual('../../v2/config/environment'),
  resend: { apiKey: 'test', fromEmail: 'from@test' },
}));

const logger = require('../../v2/utils/logger');
const { sendEmailChangedNotice, sendPasswordChangedNotice, maskEmail } = require('../../v2/services/emailService');

describe('Notices of the account', () => {
  beforeEach(() => {
    mockSend.mockResolvedValue({ error: null });
    for (const level of ['info', 'warn']) jest.spyOn(logger, level).mockImplementation(() => {});
  });

  it.each([
    ['maria.lopez@empresa.com', 'm***@e***.com'],
    ['a@b.es', 'a***@b***.es'],
    ['someone@mail.empresa.co.uk', 's***@m***.uk'],
    ['<b>x@empresa.com', '<***@e***.com'],
  ])('%s is shown as %s', (email, shown) => expect(maskEmail(email)).toBe(shown));

  it('the change of email does not carry the whole new one, in either language', async () => {
    expect(await sendEmailChangedNotice({ toEmail: 'old@test.com', newEmail: 'maria.lopez@empresa.com' })).toBe(true);
    const sent = mockSend.mock.calls[0][0];
    expect(sent.to).toBe('old@test.com');
    for (const body of [sent.html, sent.text]) {
      expect(body).toContain('m***@e***.com');
      expect(body).toContain('Si no has sido tú');
      expect(body).toContain('If it was not you');
      expect(body).toContain('help@linkkk.dev');
    }
    expect(JSON.stringify(sent)).not.toMatch(/lopez|empresa/);
  });

  it('a strange address cannot add anything to the message', async () => {
    await sendEmailChangedNotice({ toEmail: 'old@test.com', newEmail: '<img src=x>@<script>.<b>' });
    expect(mockSend.mock.calls[0][0].html).not.toMatch(/<img|<script|<b>/);
  });

  it('the change of password says how to get the account back', async () => {
    expect(await sendPasswordChangedNotice({ toEmail: 'me@test.com' })).toBe(true);
    const sent = mockSend.mock.calls[0][0];
    for (const body of [sent.html, sent.text]) expect(body).toContain('/auth/forgot-password');
  });

  it.each([
    ['the provider refuses it', () => mockSend.mockResolvedValue({ error: { message: 'no' } })],
    ['the provider breaks', () => mockSend.mockRejectedValue(new Error('down'))],
  ])('says that it was not sent when %s', async (_name, arrange) => {
    arrange();
    expect(await sendPasswordChangedNotice({ toEmail: 'me@test.com' })).toBe(false);
  });
});
