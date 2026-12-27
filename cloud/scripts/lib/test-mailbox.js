const { SMTPServer } = require('smtp-server');
const { simpleParser } = require('mailparser');

async function startMailbox() {
  const messages = [];
  let lastError;
  const server = new SMTPServer({
    name: 'isolated-mailbox.example.test', logger: false, secure: false,
    disabledCommands: ['AUTH', 'STARTTLS'], socketTimeout: 15000, size: 1024 * 1024,
    onRcptTo(address, _session, callback) {
      callback(address.address.endsWith('@example.test') ? null : new Error('Test recipients only'));
    },
    onData(stream, session, callback) {
      simpleParser(stream).then((message) => {
        messages.push({ recipients: session.envelope.rcptTo.map((item) => item.address), message });
        callback();
      }, () => callback(new Error('Test email could not be parsed')));
    }
  });
  server.on('error', (error) => { lastError = error; });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: server.server.address().port,
    count: () => messages.length,
    async waitFor(recipient, after = 0) {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (lastError) throw new Error('Isolated SMTP receiver failed');
        const entry = messages.slice(after).find((item) => item.recipients.includes(recipient));
        if (entry) return entry.message;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('Expected email was not received over SMTP');
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      messages.length = 0;
    }
  };
}

function actionLink(message, issuer) {
  for (const value of (message.text || '').split(/\s+/)) {
    try {
      const url = new URL(value);
      if (url.origin === new URL(issuer).origin && url.pathname === `${new URL(issuer).pathname}/login-actions/action-token`
        && url.searchParams.has('key')) return url.href;
    } catch {}
  }
  throw new Error('Email does not contain a trusted identity action link');
}

module.exports = { startMailbox, actionLink };
