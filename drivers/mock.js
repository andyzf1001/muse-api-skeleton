// Mock driver: no account, no login, no external calls.
// Returns a clear notice plus an echo of the last user message so that
// clients (e.g. AI Chat custom provider) can verify connectivity end to end.
// The calling username is included so multi-user routing/isolation can be
// verified from the reply itself.
export class MockDriver {
  constructor() {
    this.name = 'mock';
  }

  async health() {
    return { driver: this.name, account: null, ready: true, note: '骨架测试版，未导号' };
  }

  async *chat(messages, opts = {}) {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const who = opts.user ? `[用户: ${opts.user}] ` : '';
    const text =
      who +
      '骨架测试版，未导号：这是 mock 驱动的模拟回复，尚未接入任何 muse.ai 账号。' +
      (lastUser ? `\n你刚才说：${String(lastUser.content).slice(0, 500)}` : '');
    // Yield in chunks so SSE streaming is exercised realistically.
    for (const chunk of text.match(/.{1,12}/gs) || [text]) {
      yield chunk;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}
