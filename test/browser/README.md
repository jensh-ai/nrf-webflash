# Browser end-to-end check (optional)

`fake-serial.js` replaces `navigator.serial` with a port backed by one of the
simulated bootloaders from `test/sim/` (select with `?sim=secure|smp|legacy`).
Inject it before the page scripts, e.g. with Playwright's
`page.add_init_script(path=...)`, serve the repository root and drive the UI:
select serial port → probe → load firmware → flash.

This is not part of `npm test`; it needs a Chromium browser and Playwright.
