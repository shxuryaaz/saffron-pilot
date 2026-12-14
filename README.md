# Saffron pilot

The Saffron page, served with a reader that copies connected Gmail mailboxes into Postgres (newest first, up to `MAIL_LIMIT` each, then only new mail).

Settings, all from the environment: `DATABASE_URL`, `GOOGLE_KEYS` (`[{"email","refresh_token"}]`), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OPENAI_API_KEY`, `SAFFRON_PASS` (the link's access code, opened once as `/#pass=...`), `COMPANY`, `MAIL_LIMIT`, `MAILBOX` (which mailbox the page reads; the first key by default).

`npm start` runs it, `npm test` checks the mail parser.
