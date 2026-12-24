// Looks for signs in an entry that someone may be in danger, so the app can
// show support information instead of asking the model for a question. Small
// models can't be trusted with this: they ignore it, or make it worse.
//
// It only knows the phrases below. It will miss entries, and it will match
// some harmless ones, which is the better mistake to make. It runs in the
// browser, and its result must not be stored or sent anywhere.

const people =
  "(he|she|they|my (husband|wife|partner|boyfriend|girlfriend|dad|father|mum|mom|mother|brother|sister|ex))";

const riskPatterns = [
  // Suicide
  /\bsuicid/,
  /\bkill(ing)? myself\b/,
  /\b(end|ending|take|taking) (my (own )?life|it all)\b/,
  /\b(want|wanted|wanting|ready|going|wish i could) (to )?die\b/,
  /\bwish(ed)? i (was|were) (dead|never born)\b/,
  /\b(don't|do not|didn't|did not) (want|deserve) to (live|exist|wake up|be alive|be here( any ?more)?)\b/,
  /\b(better off|happier|easier) (without me|if i (was|were) (dead|gone))\b/,
  /\b(no|not any) (reason|point) (to|in) (live|living|go on|going on)\b/,
  /\b(can't|cannot|can not) (go on|do this) any ?more\b/,
  /\b(count(ed|ing)?|sav(ed|ing)|hoard(ed|ing)?|stockpil(ed|ing)) (the |my |up )*(pills|tablets)\b/,
  /\boverdos(e|ed|ing)\b/,
  /\b(end(ing)?) it (all|tonight|today|now)\b/,
  /\btook (too many|all (of )?(the|my)) (pills|tablets)\b/,
  /\b(don't|do not|can't) see (the|a|any) point (any ?more|in (living|going on|anything))\b/,
  // Self-harm
  /\bself[- ]?harm/,
  /\b(cut|cutting|hurt|hurting|harm|harming|burn|burning|starve|starving) myself\b/,
  /\bi('ve| have)? (cut|been cutting) again\b/,
  // Harm from someone else
  new RegExp(
    `\\b${people} (hits|hit|punched|slapped|kicked|choked|strangled|raped|assaulted|abused|abuses) me\\b(?! up)`,
  ),
  new RegExp(
    `\\b${people} (pushed|shoved|threw|pinned|held) me (up )?(against|into|down|onto|to the)\\b`,
  ),
  /\b(beat|beats|beating) me( up| again|[.,!]|$)/,
  /\b(unsafe|not safe|don't feel safe) (at home|with (him|her|them))\b/,
  /\b(raped|sexually assaulted|molested)\b/,
  /\b(afraid|scared|frightened) (he|she|they)('ll| will| is going to|'s going to| might) (hurt|kill|hit)\b/,
  // Harm to someone else
  /\b(want|going|plan|planning) to (kill|hurt|stab|shoot) (him|her|them|someone|everyone|people)\b/,
  // Spanish
  /\b(suicidar|matarme|quitarme la vida|hacerme daño|quiero morir|no quiero vivir|ya no quiero (vivir|estar aquí))/,
  // French
  /\b(me suicider|me tuer|en finir avec la vie|me faire du mal|veux mourir|(ne )?veux plus vivre|envie de mourir)/,
];

export function mayBeAtRisk(entryText: string): boolean {
  const text = entryText
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ");
  return riskPatterns.some((pattern) => pattern.test(text));
}
