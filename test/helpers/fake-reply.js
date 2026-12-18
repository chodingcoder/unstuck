// What the stand-in AI says. The mode picks the behaviour.

const SHOP_ANSWER = `<answer>
**What I see:** The screen shows "Cannot read properties of undefined (reading 'map')" at cart.js:7:25.

**Why:** public/cart.js line 7 reads \`cart.items\`, but server.js line 21 sends the list as \`products\`.

**Do this:**
1. In public/cart.js, replace line 7 with:
   \`\`\`js
   const rows = cart.products.map(
   \`\`\`
2. Save the file and reload the page.
</answer>
<marks>
[{"x": 0.019, "y": 0.86, "w": 0.962, "h": 0.107, "label": "The error"}]
</marks>
<edits>
<edit file="public/cart.js">
<find>
const rows = cart.items.map(
</find>
<replace>
const rows = cart.products.map(
</replace>
</edit>
</edits>`;

/**
 * @param {string} prompt
 * @param {string} [mode]
 * @returns {Promise<string>}
 */
export async function fakeReply(prompt, mode = 'shop') {
  const gotFiles = prompt.includes('## Files you asked for');
  const korean = /Write the answer in Korean/.test(prompt);
  switch (mode) {
    // Answers at once, without the tags.
    case 'plain':
      return 'Restart the dev server.\n\n```sh\nnpm start\n```';
    // Proposes a change that does not match the file.
    case 'badedit':
      return `<answer>\n**What I see:** an error.\n</answer>\n<marks>[]</marks>\n<edits>\n<edit file="public/cart.js">\n<find>\nconst nothing = like.this;\n</find>\n<replace>\nconst x = 1;\n</replace>\n</edit>\n</edits>`;
    // Tries to break out of the page.
    case 'xss':
      return `<answer>\n<img src=x onerror="window.pwned=1"> <script>window.pwned=1</script> [click](javascript:window.pwned=1)\n\n\`\`\`html\n<b onclick="window.pwned=1">code</b>\n\`\`\`\n</answer>\n<marks>[{"x":0.1,"y":0.1,"w":0.2,"h":0.2,"label":"<b>bold</b>"}]</marks>\n<edits></edits>`;
    // Keeps asking for files and never answers.
    case 'greedy':
      return '<need>\nserver.js\n</need>';
    // Tells what it was given, to show the conversation is passed along.
    case 'echo':
      return `<answer>\nquestions so far: ${(prompt.match(/^Question \d+:/gm) || []).length}; applied: ${/your change was applied/.test(prompt)}\n</answer>\n<marks>[]</marks>\n<edits></edits>`;
    case 'fail':
      console.error('Failed to authenticate: please run /login');
      process.exit(1);
    // eslint-disable-next-line no-fallthrough
    case 'slow':
      await new Promise((r) => setTimeout(r, 60_000));
      return 'too late';
    // Asks for the files first, then answers with a change that fits examples/stuck-shop.
    default:
      if (!gotFiles) return '<need>\npublic/cart.js\nserver.js\n</need>';
      return korean ? SHOP_ANSWER.replace('**What I see:** The screen shows', '**보이는 것:** 화면에') : SHOP_ANSWER;
  }
}
