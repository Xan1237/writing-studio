// Craft & influence library (doc 03).
// One source-linked record format for writing craft, intellectual craft and structures.
// Records are knowledge supplied to the model, not separate application features.

const SRC = {
  pullum: { label: 'Pullum — 50 Years of Stupid Grammar Advice', url: 'https://www.chronicle.com/article/50-years-of-stupid-grammar-advice/' },
  pattison: { label: 'Pattison — Writing Better Lyrics', url: 'https://www.soundonsound.com/techniques/pat-pattison-writing-better-lyrics' },
  orwell: { label: 'Orwell — Politics and the English Language', url: 'https://www.orwellfoundation.com/the-orwell-foundation/orwell/essays-and-other-works/politics-and-the-english-language/' },
  chakrabarty: { label: 'Chakrabarty et al. — AI prose edits (CHI 2025)', url: 'https://dl.acm.org/doi/full/10.1145/3706598.3713559' },
  graham: { label: 'Paul Graham — Good Writing', url: 'https://paulgraham.com/goodwriting.html' },
  elbow: { label: 'Peter Elbow — Writing Without Teachers', url: 'https://academic.oup.com/book/53321' },
  toulmin: { label: 'Toulmin method at Purdue OWL', url: 'https://owl.purdue.edu/owl/general_writing/academic_writing/historical_perspectives_on_argumentation/toulmin_argument.html' },
  uw: { label: 'UW–Madison Writing Center — Reverse outlines', url: 'https://writing.wisc.edu/handbook/processandstructure/reverseoutlines/' },
  lerman: { label: 'Liz Lerman — Critical Response Process', url: 'https://lizlerman.com/critical-response-process/' },
};

export const INFLUENCES = [
  { id: 'inf-graham', name: 'Paul Graham', source: SRC.graham },
  { id: 'inf-pullum', name: 'Geoffrey Pullum', source: SRC.pullum },
  { id: 'inf-pattison', name: 'Pat Pattison', source: SRC.pattison },
  { id: 'inf-orwell', name: 'George Orwell', source: SRC.orwell },
  { id: 'inf-chakrabarty', name: 'Chakrabarty et al.', source: SRC.chakrabarty },
  { id: 'inf-elbow', name: 'Peter Elbow', source: SRC.elbow },
  { id: 'inf-toulmin', name: 'Stephen Toulmin', source: SRC.toulmin },
  { id: 'inf-uw', name: 'UW–Madison Writing Center', source: SRC.uw },
  { id: 'inf-lerman', name: 'Liz Lerman', source: SRC.lerman },
  { id: 'inf-studio', name: 'Shreni Studio practices', source: null },
];

// [id, title, influence, sources[], principle, notice, try, conditions]
const WRITING = [
  ['wp-familiar-first', 'Put the familiar thing first', 'inf-pullum', [SRC.pullum],
    'Readers process new information best when it follows what they already have in mind.',
    'A sentence that opens with new information before the reader has a footing.',
    'Start from what the reader already has in mind, then introduce the new information.',
    'Keep a passive construction when it carries that sequence.'],
  ['wp-rule-vs-usage', 'Check the rule against what good writers do', 'inf-pullum', [SRC.pullum],
    'Many grammar flags do not match careful usage.',
    'A correction justified only by a rule of thumb.',
    'Test the grammar flag against careful usage and the writer’s actual constraints.',
    'A house style may settle a choice that grammar leaves open.'],
  ['wp-end-on-weight', 'End the sentence on the word that matters', 'inf-pullum', [SRC.pullum],
    'The end of a sentence is its natural point of emphasis.',
    'A sentence whose important word is buried in the middle.',
    'Move the point of emphasis to the sentence ending. Read both endings aloud before choosing.',
    ''],
  ['wp-space-after', 'Put the important line where there is space after it', 'inf-pattison', [SRC.pattison],
    'A line lands harder when silence follows it (adapted from a lyricist’s use of silence).',
    'A line that should land but is immediately followed by more text.',
    'Try a paragraph break after the line that should land.',
    'An adaptation from song to prose; not every key line needs isolation.'],
  ['wp-seven-ai-faults', 'Check for the seven things writers edit out of AI prose', 'inf-chakrabarty', [SRC.chakrabarty],
    'Professional writers repeatedly edit the same faults out of generated prose.',
    'Cliché, excess explanation, decorative prose, awkward sentence structure, vague detail, awkward phrasing, shifts in tense.',
    'Inspect a generated passage for these faults and identify the particular fault that matters here.',
    'Name the one fault that matters, not a checklist.'],
  ['wp-prefab-phrase', 'Cut the prefabricated phrase', 'inf-orwell', [SRC.pattison, SRC.orwell, SRC.chakrabarty],
    'Ready-made phrases stand in for what the writer actually saw or meant.',
    'A stock phrase the reader has met many times before.',
    'Underline the ready-made phrase. Ask what the writer actually saw or meant before suggesting a replacement.',
    'Do not substitute a fresher cliché.'],
  ['wp-cut-telling', 'Cut the telling', 'inf-chakrabarty', [SRC.chakrabarty],
    'Explaining the point after the detail has made it weakens the detail.',
    'A sentence that explains what the preceding detail already shows.',
    'Offer the passage with the explaining sentence removed. Can the reader already infer the point from the detail?',
    'Keep the explanation if the reader genuinely cannot infer it.'],
  ['wp-take-out-ornament', 'Take out the ornament', 'inf-chakrabarty', [SRC.chakrabarty],
    'Decoration that carries no meaning distracts from meaning.',
    'Imagery or flourish that does no work.',
    'Place a plain version beside the decorated one.',
    'Keep an image when it contributes meaning.'],
  ['wp-specific-senses', 'Go specific and close to the senses', 'inf-pattison', [SRC.pattison, SRC.chakrabarty],
    'Concrete sensory detail makes writing credible and alive.',
    'Writing that feels flat or general.',
    'Ask for a sound, sight or physical detail the writer remembers.',
    'Never invent the detail: an invented detail would change the evidence.'],
  ['wp-verb-power', 'Match the verb’s power to the idea', 'inf-pattison', [SRC.pattison],
    'Verbs carry the energy of a sentence.',
    'A weak verb where the action carries weight.',
    'Try a stronger verb where the action carries weight.',
    'A quiet verb can be exactly right for a quiet moment.'],
  ['wp-write-it-down', 'Write it down so there is something to rewrite', 'inf-pattison', [SRC.pattison],
    'A rough draft gives both participants something to react to.',
    'A writer circling an idea without any text to work on.',
    'Make a rough paragraph to work on.',
    'The first thing written may belong halfway down the finished piece.'],
  ['wp-where-it-catches', 'Where it catches, ask what you mean', 'inf-graham', [SRC.graham],
    'A sentence that resists rewriting often hides an unresolved thought.',
    'A sentence that resists rewriting because two meanings remain unresolved.',
    'Pause there. Ask which of the two meanings the writer intends before smoothing the language.',
    'If the writer already knows the meaning and wants a local edit, carry out the edit.'],
  ['wp-one-line-shorter', 'Make the passage one line shorter', 'inf-graham', [SRC.graham],
    'Compression reveals what a passage is really for.',
    'A paragraph that may be carrying more than its point needs.',
    'Try the same paragraph a line shorter and compare what survives.',
    'Restore the detail if compression costs the point.'],
  ['wp-rhythm-follows-idea', 'Let the rhythm follow the idea', 'inf-graham', [SRC.graham],
    'Sentence pace and length should track the movement of the thought.',
    'A troublesome sentence whose rhythm fights its neighbours.',
    'Read it beside its neighbours. Let a turn in the idea set the pace and length.',
    ''],
];

// [id, title, contribution]
const INTELLECTUAL = [
  ['ip-interesting-thing', 'Find the interesting thing', 'Pick up on a detail whose implications the opening question overlooks. Explain why it might deserve a paragraph.'],
  ['ip-distinguish-concepts', 'Distinguish concepts', 'Give separate names to two meanings the draft treats as one, then see which the writer intends.'],
  ['ip-examine-assumptions', 'Examine assumptions', 'Make the premise connecting an observation to a conclusion explicit and ask whether it holds.'],
  ['ip-counterexample', 'Find the counterexample', 'Look for a credible case the generalisation fails to explain. Let it narrow or overturn the claim.'],
  ['ip-change-perspective', 'Change perspective', 'Read the same observation from another participant’s position. Identify what becomes visible from there.'],
  ['ip-cross-discipline', 'Connect across disciplines', 'Borrow a mechanism from another field. Say where the analogy breaks.'],
  ['ip-follow-implication', 'Follow the implication', 'Take the writer’s premise seriously enough to ask what else would be true if it held.'],
  ['ip-find-mechanism', 'Find the mechanism', 'Trace the missing step between a proposed cause and the result. Leave the gap visible if neither participant knows.'],
  ['ip-abstraction-reality', 'Move between abstraction and reality', 'Ask for the lived instance behind a general statement, then test whether the principle fits another instance.'],
  ['ip-deeper-question', 'Find the deeper question', 'When the evidence keeps resisting the original question, offer the nearby question it might answer.'],
  ['ip-calibrate-conviction', 'Calibrate conviction', 'Separate what was observed, what the writer infers, and what would require further evidence.'],
  ['ip-discover-making', 'Discover through making', 'Offer a provisional sentence or opening. The writer’s objection may be the first precise account of their idea.'],
];

// [id, title, makesPossible, influence, sources[], conditions]
const STRUCTURES = [
  ['st-freewriting', 'Freewriting', 'Generate material before judging it.', 'inf-elbow', [SRC.elbow], ''],
  ['st-argument-map', 'Argument map', 'Expose the assumption between evidence and claim, and possible rebuttals.', 'inf-toulmin', [SRC.toulmin], ''],
  ['st-reverse-outline', 'Reverse outline', 'Identify what each paragraph actually does, including missing steps.', 'inf-uw', [SRC.uw], ''],
  ['st-maker-directed', 'Maker-directed feedback', 'Let the maker direct the inquiry and decide whether to hear an opinion.', 'inf-lerman', [SRC.lerman], 'Ask before offering an opinion.'],
  ['st-opposing-readings', 'Opposing readings', 'Develop a question through competing interpretations.', 'inf-studio', [], ''],
  ['st-narrative-arc', 'Narrative arc', 'Examine sequence, pacing and what the reader learns.', 'inf-studio', [], 'Through conversation.'],
  ['st-temporary-alternatives', 'Temporary alternatives', 'Try a different direction without losing the original.', 'inf-studio', [], 'Alternatives never replace the original until the writer chooses.'],
  ['st-constraint-rewrite', 'Constraint-based rewriting', 'Change one property, such as length, and compare what survives.', 'inf-studio', [], ''],
  ['st-reader-simulation', 'Reader simulation', 'Explore how a reader might interpret the piece.', 'inf-studio', [], 'A hypothesis, not reader evidence. Say so.'],
];

export function defaultLibrary() {
  const records = [];
  for (const [id, title, influence, sources, principle, notice, tryIt, conditions] of WRITING) {
    records.push({ id, version: 1, type: 'writing_craft', title, influence, sources, principle, notice, try: tryIt, conditions, active: true, adaptedFrom: null, personal: false });
  }
  for (const [id, title, contribution] of INTELLECTUAL) {
    records.push({ id, version: 1, type: 'intellectual_craft', title, influence: 'inf-studio', sources: [], principle: contribution, notice: '', try: contribution, conditions: '', active: true, adaptedFrom: null, personal: false });
  }
  for (const [id, title, makes, influence, sources, conditions] of STRUCTURES) {
    // Structures start inactive: the writer chooses to bring them in.
    records.push({ id, version: 1, type: 'structure', title, influence, sources, principle: makes, notice: '', try: makes, conditions, active: false, adaptedFrom: null, personal: false });
  }
  return records;
}

export function influenceName(id) {
  return INFLUENCES.find((i) => i.id === id)?.name ?? 'Personal';
}
