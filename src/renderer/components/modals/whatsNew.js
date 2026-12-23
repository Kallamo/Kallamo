const RELEASE_2_0_0 = {
  sections: {
    // Added may be grouped by area: each key is a subtitle over its own list.
    Added: {
      Roleplay: [
        "Turn any workspace into a story you play. Pick your character, set the scene, and a clock keeps time on your world's own calendar.",
        'Start a new story in any world, or play Evenwell again with someone else.',
        'A panel beside the chat shows where you are, who is around, what you carry and how much health or energy is left, and you can change any of it by hand.',
        'After every reply, the Narrative State updates the scene, the time, what everyone carries, their resources and their relationships. Bigger changes, like a secret coming out, wait for your approval.',
        'Characters can grow with levels, attributes and skills that use your own rank names.',
        'Who is in the conversation follows the story, and paying, buying or trading moves coins and items between inventories, in whatever language you play.',
        'Conditions your world defines come and go with the story, characters recover while they sleep or rest, and growth is weighed when a scene ends.',
        'Each workspace keeps a Chat and a Roleplay conversation side by side.',
      ],
      'Who knows what': [
        'Each character knows only what they saw, were told or remember, so a secret stays out of a scene until someone in it finds out.',
        'Memories fade as story time passes and return when recalled, and characters remember the earlier scenes they witnessed.',
        'Before each reply, Kallamo plans what the turn needs from the story and your world, within a set budget.',
        'The Knowledge tab lets you decide what a character knows, believes and remembers about anyone or anything in your world.',
        'Factions share what they know with their members, and regions and towns with the people who live there.',
      ],
      Worldbuild: [
        'Already have a world? Create with AI reads your notes, documents, or SillyTavern character cards and lorebooks, and turns them into Worldbuild sheets you review before anything is saved.',
        'Give your world its own calendar, with months, eras and seasons. Dates, birthdays and events follow it, and an event can keep hours, last several days or fall on chosen weekdays.',
        'A Rules page holds resources such as health or mana, how characters level up, and the skills they can learn.',
        'Record each time an event happened, who was there and what it changed.',
        'Shape each kind of entry with your own fields, give places a size from a whole region down to a single room, and add portraits and scene backgrounds.',
        'Hide spoilers from whoever reads a sheet until they click them. The AI still knows them.',
        'Write journals, letters and notices in the Writing Desk that the AI reads only when someone opens them in a scene.',
        'Custom fields can carry guidance the AI follows while it writes and while it updates your sheets.',
      ],
      'Getting started': [
        'New installs open with Evenwell, a sample roleplay story, and a step-by-step guide that connects a model with you.',
        'When a story has no model yet, Kallamo says what is missing and takes you straight to it.',
        'Universal GM narrates any world from its lore, and Universal GM Lite does it with simpler rules for local models.',
      ],
      'Connections and models': [
        'Connections can send extra headers, so services such as OpenCode Go can be used.',
        "Fetch models lists a provider's models, and typing in the model field searches them.",
        'A Thinking models setting gives models that reason room to answer, whatever their name.',
      ],
      'Cost and safety': [
        'The part of each request that repeats stays the same between turns, so providers that cache it charge less for it. The token panel shows what the reply, the research and the Narrative State each read from the cache.',
        'In a roleplay, research runs only for what lies outside the scene, and the Narrative State reads only what the turn touches.',
        'Before an update touches your data, Kallamo saves a copy, and puts everything back if the update cannot finish.',
        'Local servers share their context size and receive the reply shape, so requests fit and story updates stay in shape.',
      ],
    },
    Changed: [
      'Kallamo is redesigned from end to end: the chat, Memory, the Writing Desk, Worldbuild, Configuration, Settings, Workspaces and the Library.',
      'A splash window covers checking for updates and opening, with an option to open now and update later.',
      'Regenerating or switching a roleplay reply first undoes the story state of the reply it replaces, and reverting or deleting turns removes what they wrote to the story.',
      'The reply is ready at once while the Narrative State catches up in the background.',
      'Workspaces open without the conversation jumping, switching between areas is faster, and long conversations stay responsive.',
      'Update entities runs in the background with progress, Stop and a list of failures to retry.',
      'Speech in replies can have its own color, in Settings > Appearance.',
      'Local or compatible is now OpenAI-compatible, for local servers and any other /v1 API.',
      'Side panels can be resized and the Roleplay panel rearranged, and Ctrl+F finds anything in the chat.',
    ],
    Fixed: [
      'Newer Claude models no longer fail with an error about temperature.',
      'Stop ends the reply it was pressed for, and a stopped reply no longer shows up in the next one.',
      'A dropped connection names its cause instead of fetch failed.',
      'Background AI tasks stay within your MAX API Payload, like the chat.',
      'Deleting a workspace, chapter, profile or connection removes everything that pointed at it.',
      'Menus near the edge of the window stay fully visible, and button labels stay on one line.',
      "The context meter and Summarize no longer count a reply's reasoning.",
    ],
  },
};

// Shown once on 2.0.0 to everyone, beta players included, and to every new install of the 2.x line.
// Highlights marked `engine: 'umwelt'` run on Umwelt and sit together under its lockup.
export const GLOBAL_WHATS_NEW = {
  version: '2.0',
  title: 'Roleplay Mode and a world that remembers',
  intro: [
    'Kallamo 2.0 is out. Play a story while it keeps itself straight, build the rules of your world, and find every screen redesigned. The story runs on Umwelt, our epistemic state engine, which keeps what happened and what each character knows.',
    'Thanks to everyone who played the betas and told us what broke. Everything you already made is right where you left it.',
  ],
  highlights: [
    {
      engine: 'umwelt',
      icon: 'Drama',
      title: 'Roleplay with a Narrative State',
      text: 'Play a character while the story keeps itself straight: the scene, the time, inventories, resources and relationships update after every reply, and bigger changes wait for your review.',
    },
    {
      engine: 'umwelt',
      icon: 'Brain',
      title: 'Characters know only what reached them',
      text: 'Each character holds what they saw, were told and remember, so a secret stays out of the scene until someone in it learns it.',
    },
    {
      engine: 'umwelt',
      icon: 'History',
      title: 'Memories that fade and return',
      text: 'What the story stops drawing on drifts out of reach as story time passes and comes back when someone recalls it.',
    },
    {
      icon: 'Globe2',
      title: 'Worldbuild holds the rules',
      text: 'Resources, conditions, levels, skills and your own calendar live on a Rules page, and Create with AI turns notes, documents or SillyTavern cards into sheets you review first.',
    },
    {
      icon: 'Sparkles',
      title: 'A new Kallamo, end to end',
      text: 'Every screen is redesigned: the chat, Memory, the Writing Desk, Worldbuild, Configuration, Settings and the Library, with one look and one set of icons throughout.',
    },
  ],
};

// An item is a line of text, or { text, credit: { handle, pull } } for a contributor's pull request.
// Every release of the line, newest first. A patch's notes lead the window for someone who updated
// to it; the rest fold by version under the overview.
export const RELEASES = [
  {
    version: '2.0.3',
    date: '2026-12-23',
    sections: {
      Added: [
        'Snow, lights and garlands until the next update. Settings › Appearance turns them off, all at once or place by place.',
        'If the interface fails, a screen says what went wrong and lets you reload, instead of an empty window.',
        'A Ko-fi button in Workspaces, for anyone who wants to support Kallamo, and a place in About for the people who do.',
      ],
      Fixed: [
        'Find in the chat no longer blanks the window when you search a single letter in a very long history.',
        'A common word like "threshold" is no longer taken for someone or something with that name.',
        'The Narrative State no longer brings in the wrong character when someone new appears.',
        'One mention the Tagger cannot use no longer fails the passages around it.',
        'In the Writing Desk, Try again on a failed memory update now retries the passages that failed.',
        'The Update entities error card counts only the sheets that were read.',
      ],
    },
  },
  {
    version: '2.0.2',
    date: '2026-12-17',
    sections: {
      Added: [
        'The Writing Desk sends the Worldbuild sheets of what the passage and your instruction name.',
        'About lists the people who contributed to Kallamo.',
        'When Kallamo freezes or a process ends unexpectedly, the log records it.',
      ],
      Changed: [
        'The roleplay narrator reads the whole sheet of the scene\'s location, and in a room the place around it too.',
        'The Library button stays in the top bar on every screen, and Settings lights while it is open.',
      ],
      Fixed: [
        'Update entities and the Tagger stop at the first connection failure instead of waiting on every sheet or passage.',
        'Update memory in the Writing Desk stays visible across chapters and views and tells you when it ends.',
        'In the Writing Desk, new lines and accepted AI text keep the font around them.',
        'In the Writing Desk, Find keeps up with your edits, so the next match lands on the right words.',
        'A roleplay turn whose story update comes back empty can be retried instead of being recorded with no changes.',
        'Requests to a local model no longer come back empty because reasoning did not fit the context window.',
        'Reasoning that only closes its tag shows as reasoning, not as the reply.',
        'Scene plan lines written without their tag no longer show in the reply.',
        'A short name or a name that may be someone already known no longer creates a duplicate sheet, and a revealed identity can be merged into the sheet it belongs to.',
        'Starting a new story keeps what an import or Create with AI filled in.',
        'Editing an earlier message no longer brings summaries of the turns after it into the search.',
        { text: 'Create with AI and Update entities no longer fail on a sheet the story had not met yet.', credit: { handle: 'lotaris-xx', pull: 10 } },
        'On Windows, an update that leaves the app missing says so instead of finishing silently.',
      ],
    },
  },
  {
    version: '2.0.1',
    date: '2026-12-09',
    sections: {
      Added: [
        'Settings › Embeddings can fetch the models a connection lists, embedding models first. A name it does not list can still be typed.',
        'What\'s New lists every release of the line, and after a patch update a pill in the title bar opens its notes.',
      ],
      Changed: [
        'The Windows shortcuts show just "Kallamo" instead of the tagline.',
      ],
      Fixed: [
        'On Linux, Searchable memories and .txt files index again with the built-in embedding model.',
        'On Linux, portraits, scene backgrounds, covers, attachments and the other images you add show again.',
        'An item a character picks up reaches their inventory, equipped when the story says they put it on.',
        'The Narrative State review says "nothing" when a scene has no objects.',
        'A Summarize that fails says what went wrong.',
        'Deleting the connection your Embeddings use moves them back to the model on this computer, which indexes everything again. The delete dialog says so first.',
        'A reply whose search through documents and memories failed says so under the message.',
        'Changing the embedding engine, connection or model no longer hides what was indexed before. The model on this computer re-indexes on its own; for a connection, Settings › Embeddings asks first, since each passage is a request the provider may charge for.',
      ],
    },
  },
  { version: '2.0.0', date: '2026-12-04', sections: RELEASE_2_0_0.sections },
];
