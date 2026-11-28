// Premise check: before building on a ticket's main claim (an address, a count, "the original does X"), a second
// agent re-checks it and records the verdict on the ticket as one line:
//   Premise: holds|wrong|partly | <agent> | <date time> | <evidence>
// Four mahoyo tickets (E112, E116, E121, E127) rested on premises that were wrong, found only after a full build
// session each. The rule that asks for a check is deliberately simple: Type: bug and a Plain line that cites a hex
// address (0x plus six or more digits). `issue start` prints a notice for those tickets until a check is recorded.
export const VERDICTS = ['holds', 'wrong', 'partly']

const ADDRESS = /\b0x[0-9a-f]{6,}\b/i

export const needsPremise = it => Boolean(it) && String(it.type ?? '').toLowerCase() === 'bug' && ADDRESS.test(it.plain ?? '')

export function parsePremise (raw) {
  const parts = String(raw ?? '').split(' | ')
  const verdict = parts[0]?.trim().toLowerCase()
  if (!VERDICTS.includes(verdict)) return null
  return { verdict, by: parts[1]?.trim() || null, at: parts[2]?.trim() || null, evidence: parts.slice(3).join(' | ').trim() || null }
}

export const formatPremise = ({ verdict, by, at, evidence }) =>
  [verdict, by, at, String(evidence).replace(/\s*\|\s*/g, ' / ').replace(/\s+/g, ' ').trim()].join(' | ')

const same = (a, b) => Boolean(a) && Boolean(b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase()

// 'n/a' (no check needed) | 'missing' | 'holds' | 'wrong' | 'partly'
export function premiseState (it) {
  const p = parsePremise(it?.premise)
  if (p) return p.verdict
  return needsPremise(it) ? 'missing' : 'n/a'
}

// Lines `issue start` prints for a ticket, or [] when nothing is needed.
export function premiseNotice (it) {
  const p = parsePremise(it.premise)
  if (p?.verdict === 'wrong') {
    return [`PREMISE WRONG (checked by ${p.by ?? '?'}, ${p.at ?? '?'}): ${p.evidence ?? ''}`,
      `  do not build on it; a lead or the user decides: npm run issue -- drop ${it.id} --reason "<evidence>"`]
  }
  if (p?.verdict === 'partly') return [`premise partly holds (checked by ${p.by ?? '?'}, ${p.at ?? '?'}): ${p.evidence ?? ''}`, `  re-state Plain/Gate first: npm run issue -- plain ${it.id} "<corrected sentence>"`]
  if (p) return []
  if (!needsPremise(it)) return []
  return [`NO PREMISE CHECK on ${it.id}: its Plain cites addresses, so its main claim may be wrong (4 mahoyo tickets were).`,
    `  re-check the claim yourself first (or ask another agent), then: npm run issue -- premise ${it.id} --by "<agent>" --verdict holds|wrong|partly --evidence "<what you checked>"`,
    '  the checker must not be the agent that filed the ticket; start the build only after the verdict.']
}

// Why `by` may not record a check on `it`, or null.
export function premiseRefusal (it, by) {
  if (same(it.createdBy, by)) return `${it.id} was filed by ${it.createdBy}; the premise check must come from another agent`
  return null
}
