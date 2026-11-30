'use strict';
// Test fixture: a fake agent that points the user at commands. Only the first line (a catalog command) may become a card;
// the others are refused or stay text; past three cards a run puts no more.
const out = (l) => process.stdout.write(l + '\n');
out('working');
out('::spectoflow suggest {"id":"connect","params":{"service":"github"}}');
out('::spectoflow suggest {"id":"rm","params":{"x":"y"}}');
out('::spectoflow suggest {"id":"connect","params":{"service":"github; id"}}');
out('run `gh auth login` yourself');
out('::spectoflow suggest {"id":"install-cli","params":{"tool":"vercel"}}');
out('::spectoflow suggest {"id":"docker-start"}');
out('::spectoflow suggest {"id":"spectoflow-version"}');
out('done');
