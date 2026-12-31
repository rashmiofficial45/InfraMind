import type { Passage } from './rag.js';

const records = {
  "Fern": "The Fern database connection pool size is 18. The database connection pool size is 18. Fern snapshot verification is owned by Elm team.",
  "Harbor-east": "# Harbor east release\n\nThe Harbor east owner is Cedar team. Harbor east deploys at 03:20 UTC on Tuesdays. East maintenance lasts 35 minutes. Harbor east uses a retry limit of three attempts and a timeout of 45 seconds.\n\n## Release procedure\n\n- [ ] Freeze the east queue.\n- [ ] Save a snapshot with tag blue.\n- [ ] Run the validation command.\n- [ ] Resume only when the backlog falls below 20 jobs.\n\n```sh\nharbor validate --region east --tag blue\n```\n\nIf validation fails, keep the east queue frozen and contact Cedar team. Never resume during a failed validation.",
  "Harbor-west": "Harbor west is owned by Maple team. Harbor west deploys on Fridays at 21:10 UTC. West maintenance lasts 50 minutes. Harbor west uses a retry limit of five attempts and a timeout of 75 seconds.\nThe west queue can resume below 12 jobs after validation. The west snapshot tag is amber.",
  "Pine": "The Pine database connection pool size is 36. The database connection pool size is 36. Pine snapshot verification is owned by Birch team.",
  "Quartz": "# Quartz retention\n\n| Tier | Keep | Storage |\n| --- | --- | --- |\n| Standard | 14 days | warm |\n| Premium | 42 days | cold |\n\nQuartz deletion requests require approval from two reviewers. A legal hold suspends deletion for both tiers until the hold is released.\n\n```javascript\nconst days = { standard: 14, premium: 42 };\nconsole.log(days.premium - days.standard);\n```"
};

export const complexDemoPassages: Passage[] = [
  ...Object.entries(records).map(([title, text]): Passage => ({
    kind: 'document', title: title + ' — synthetic runbook', recordId: title, passageId: title, part: 1, text,
  })),
  ...[
    // The handbook and procedure share a document ID. Separate page IDs let the demo cite the
    // instructions without attributing them to the ownership page.
    'Cobalt resolver handbook. Maintenance is owned by the Cobalt operations team.',
    'Open the Cobalt resolver console. Select the cache tab. Wait for 28 seconds. Confirm the cache status is healthy.',
  ].map((text, index): Passage => ({
    kind: 'document', title: 'Cobalt resolver — synthetic runbook', recordId: 'Cobalt-resolver',
    passageId: 'Cobalt-resolver-' + (index + 1), part: index + 1, page: index + 1, text,
  })),
];
