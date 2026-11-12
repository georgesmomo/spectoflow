'use strict';
// Test fixture: an agent that proves it ran by creating the file named in STF_MARKER.
require('node:fs').writeFileSync(process.env.STF_MARKER, 'ran');
