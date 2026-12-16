// Browser driver placeholder — NOT implemented, no login, no cookies.
//
// Intended design (future, only with owner's explicit approval and a
// throwaway test account, never the main account):
//   1. Launch headless Chromium / Camoufox with an isolated profile.
//   2. Inject session cookies exported by the owner for a test account
//      (stored only on the server, chmod 600, never in git/chat).
//   3. Open muse.ai, fill the prompt box, submit, stream DOM text back.
//   4. Health = session still valid; on expiry, report and stop.
//
// Known risks recorded up front: reverse-engineering the web UI breaks
// whenever Meta ships a redesign, and accounts used this way can be
// banned. That is why this skeleton ships with the mock driver only.
export class BrowserDriver {
  constructor() {
    this.name = 'browser';
  }

  async health() {
    return {
      driver: this.name,
      account: null,
      ready: false,
      note: '浏览器驱动未实现（占位），未导号、未登录',
    };
  }

  async *chat(_messages, _opts = {}) {
    throw new Error(
      'browser driver not implemented: skeleton only, no account imported, no login performed'
    );
  }
}
