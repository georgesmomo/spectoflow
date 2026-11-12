'use strict';
// In-memory notes store.
function createStore() {
  const notes = [];
  let nextId = 1;
  return {
    add({ title, body }) {
      if (!title || typeof title !== 'string') throw new Error('title is required');
      const note = { id: nextId++, title, body: body || '' };
      notes.push(note);
      return note;
    },
    list() { return notes.slice(); },
    remove(id) {
      const i = notes.findIndex((n) => n.id === id);
      if (i < 0) return false;
      notes.splice(i, 1);
      return true;
    },
  };
}

module.exports = { createStore };
