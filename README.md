# CadenceLock (Lite)

Keystroke rhythm authenticator built for **Script Wars 2026 (Task 01)**.

## README Questions

### Question 01
> If I type 5 letters, hit Backspace twice, and then hold Shift for a capital letter, how does your keydown handler keep the timestamps synced with the actual text? Show me where you handle that in your code.

Timestamp sync is handled in `app.js` by `isPrintableKey(e)`, `handleKeyDown(e, target)`, and the post-input guard `syncBuffer(target)`:

1. **5 letters typed:** Each passes `isPrintableKey(e)` (`e.key.length === 1` without `ctrlKey`/`metaKey`/`altKey`), adding 5 `performance.now()` timestamps: `[t0, t1, t2, t3, t4]`.
2. **Backspace pressed twice:** `handleKeyDown` checks `e.key === 'Backspace'` and calls `buf.splice(start - 1, 1)` twice, removing `t4` and `t3` to leave `[t0, t1, t2]`.
3. **Shift held down:** On the initial press, `e.key === 'Shift'` (`length !== 1`), so `isPrintableKey(e)` returns `false` and nothing is recorded. Any held-key repeats hit `if (e.repeat) return;` and are ignored.
4. **Capital letter pressed:** `e.key` is a single uppercase character (e.g. `'A'`), `e.repeat` is `false`, so one timestamp `t5` is spliced in. The buffer is `[t0, t1, t2, t5]` (length 4), matching the 4 characters in the input.
5. **Post-input guard:** `syncBuffer(target)` runs on `input` to trim the buffer after bulk deletes (`Ctrl+Backspace`) or clear it if the field is emptied.

```js
function isPrintableKey(e) {
  return e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
}

function handleKeyDown(e, target) {
  if (e.repeat) return;

  const input = $(`${target}-input`);
  const buf = state.buffers[target];
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;

  if (e.key === 'Backspace') {
    if (end > start) buf.splice(start, end - start);
    else if (start > 0) buf.splice(start - 1, 1);
    return;
  }

  if (!isPrintableKey(e)) return;

  const now = performance.now();
  if (end > start) buf.splice(start, end - start, now);
  else buf.splice(start, 0, now);
}
```

### Question 02
> Open your scoring function. If the saved gap between two keys is 200ms and I type it in 300ms, what exact score does your code give me, and what changes when I drag the tolerance slider?

In `scoreAttempt(expected, actual, tolerancePct, mode)` (`app.js`):

```js
errorRatio = Math.abs(act - exp) / Math.max(exp, 1);
const intervalScore = Math.max(0, 1 - errorRatio) * 100;
```

- **Exact score (Strict ms mode):**
  - `Math.abs(300 - 200) / 200 = 0.5`
  - `Math.max(0, 1 - 0.5) * 100 = 50.0%`
- **Normalized mode note:** If every interval in the passphrase scales uniformly (e.g. `1.5×` slower), both arrays normalize to the same ratios (`errorRatio = 0`), giving `100.0%`.

**What changes when dragging `#tolerance-slider` (`5` to `50`, default `25`):**
1. **Pass threshold (`requiredScore = 100 - tolerancePct`):** Moves between `95%` (`±5%`) and `50%` (`±50%`). At `±25%` (`75%` required), `50.0%` is denied; dragging to `±50%` (`50%` required) immediately re-scores it as unlocked via `reScoreLast()`.
2. **Threshold marker:** Moves `#score-threshold` along the progress bar to `requiredScore%`.
3. **Per-beat bar colors:** Re-classifies each interval against `tolRatio = tolerancePct / 100` (`<= tolRatio` match/green, `<= tolRatio * 1.5` close/amber, else off/red).

## Screenshots

### Enrollment Mode
![Enrollment Mode](./screenshots/enroll.png)

### Verification Mode
![Verification Mode](./screenshots/verify.png)

## Tech Stack

- **HTML5:** Semantic structure (`<main>`, `<section>`, `<form>`, `<output>`)
- **CSS3:** Custom properties (`--state-color`, `--match`, `--mismatch`) and smooth bar transitions
- **JavaScript (ES6+):** `performance.now()`, `keydown` / `input` / `paste` / `drop` events, `localStorage`
- **Dependencies:** None (Vanilla HTML, CSS, JS)

## Project Details

- **Enrollment:** 3 consecutive passphrase entries averaged via `averageProfile()` and saved in `localStorage` (`cadencelock_profile_v1`).
- **Verification:** Compares exact text plus inter-key timing in **Strict ms** or **Normalized** mode, with live expected-vs-actual cadence bars and a 5-attempt history log.

## Run Locally

Open `index.html` in a browser or serve the folder:

```bash
npx serve .
```
