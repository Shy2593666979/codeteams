// A real TTY fixture: redraws its screen, consumes arrow keys, then requests a callback code.
process.stdin.setRawMode(true);
process.stdin.resume();
let step = 0;
let selected = 0;
const show = (text: string) => process.stdout.write(`\x1b[2J\x1b[H${text}`);
show("Choose login method\r\n● Browser login\r\n○ Device code\r\n");
process.stdin.on("data", (chunk) => {
  const text = String(chunk);
  if (step === 0) {
    if (text.includes("\x1b[B")) selected++;
    if (text.includes("\r")) {
      if (selected !== 1) process.exit(2);
      step++;
      show("Open https://example.com/oauth/device\r\nDevice code: ABCD-EFGH\r\nPaste the authorization code:\r\n");
    }
  } else if (text.includes("\r")) {
    show("Authentication successful.\r\n");
    setTimeout(() => process.exit(0), 300);
  }
});
