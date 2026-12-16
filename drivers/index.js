import { MockDriver } from './mock.js';
import { BrowserDriver } from './browser.js';

// Driver selection: DRIVER env, default mock. The browser driver is a
// placeholder that refuses to run until it is deliberately implemented.
export function createDriver(name = process.env.DRIVER || 'mock') {
  switch (name) {
    case 'mock':
      return new MockDriver();
    case 'browser':
      return new BrowserDriver();
    default:
      throw new Error(`unknown driver: ${name}`);
  }
}
