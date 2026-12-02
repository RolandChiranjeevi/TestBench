// Logs the agent's browser profile in with the test account, for testpilot/tools/login.py (which is the only thing that runs it). It reads {loginUrl, username, password} as JSON on standard
// input, never from the command line, and prints one line, `login: done (...)` or `login: failed (...)`, never the user name or the password.
// It fills the first visible text field and the visible password field of the login address, presses Enter, and then checks two things: the password field is gone, and it is still
// gone after the browser is closed and opened again, because the agent's browser opens this profile afterwards (a login kept only in a session cookie would be lost).
import { chromium } from "playwright-core";

const profile = process.argv[2];
let input = "";
for await (const chunk of process.stdin) input += chunk;
const { loginUrl, username, password } = JSON.parse(input);
const clean = (s) => String(s).split("\n")[0].replaceAll(password, "[redacted]").replaceAll(username, "[redacted]").slice(0, 200);
const NAME_FIELD = "input:not([type=password]):not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):visible";
const loginForm = async (page) => (await page.locator("input[type=password]:visible").count()) > 0;
const pathOf = (u) => new URL(u).pathname.replace(/\/+$/, "");
// The full browser, without a window. With a plain `headless: true` Playwright starts its separate headless shell, which keeps cookies in a way the agent's visible Chrome cannot read:
// the shell saw itself logged in after a restart while the agent's browser was logged out (live run 8). `channel: "chromium"` is the same browser the agent uses.
const BROWSER = { headless: true, channel: "chromium" };

let ctx = null;
const done = (line, code) => { console.log(line); process.exitCode = code; };
try {
  try {
    ctx = await chromium.launchPersistentContext(profile, BROWSER);
  } catch (e) {
    throw new Error(`the browser profile is in use or cannot be opened, so run this before the first browser call (${clean(e.message)})`);
  }
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(loginUrl, { waitUntil: "load", timeout: 30_000 });
  if (!(await loginForm(page))) {
    if (pathOf(page.url()) !== pathOf(loginUrl)) done(`login: done (already logged in: the login address sent the browser on to ${new URL(page.url()).pathname})`, 0);
    else throw new Error("there is no password field at the login address");
  } else {
    const name = page.locator(NAME_FIELD).first();
    if ((await name.count()) === 0) throw new Error("there is no user name field next to the password field");
    await name.fill(username);
    const field = page.locator("input[type=password]:visible").first();
    await field.fill(password);
    await field.press("Enter");
    for (let i = 0; i < 30 && (await loginForm(page)); i++) await page.waitForTimeout(500);
    if (await loginForm(page)) throw new Error("the login form is still there after it was sent: a wrong user name or password, or a step this script does not do (a captcha, a second factor)");
    const after = page.url();
    await ctx.close();
    ctx = await chromium.launchPersistentContext(profile, BROWSER);
    const again = ctx.pages()[0] ?? (await ctx.newPage());
    await again.goto(after, { waitUntil: "load", timeout: 30_000 });
    if (await loginForm(again)) throw new Error("the login is lost when the browser starts again (it is kept only for the session)");
    done(`login: done (logged in at ${new URL(after).host}; the login is still there after a restart of the browser)`, 0);
  }
} catch (e) {
  done(`login: failed (${clean(e.message)})`, 1);
} finally {
  await ctx?.close().catch(() => {});
}
