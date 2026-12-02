import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planChange,
  mergePlans,
  extractText,
  messageSortKey,
  sortKeyRange,
  isAwaiting,
  previewText,
  typeLabel,
} from './whatsappMonitor.ts';

const META = { metadata: { phone_number_id: '111', display_phone_number: '92 311 1555426' } };

test('a customer message is one message write and one chat update, named from contacts', () => {
  const plan = planChange('waba1', 'messages', {
    ...META,
    contacts: [{ wa_id: '923001234567', profile: { name: 'Imran Khan' } }],
    messages: [{ id: 'wamid.1', from: '923001234567', timestamp: '1764662400', type: 'text', text: { body: 'Plot price?' } }],
  });
  assert.equal(plan.messages.length, 1);
  const m = plan.messages[0];
  assert.equal(m.id, 'wamid.1');
  assert.equal(m.data.conversationId, '111_923001234567');
  assert.equal(m.data.direction, 'in');
  assert.equal(m.data.text, 'Plot price?');
  assert.equal(m.stampReceived, true);
  assert.equal(plan.chats.length, 1);
  assert.equal(plan.chats[0].customerName, 'Imran Khan');
  assert.equal(plan.chats[0].lastMessage, 'Plot price?');
});

test('the employee replying from the phone is an outgoing message on the same chat', () => {
  const plan = planChange('waba1', 'smb_message_echoes', {
    ...META,
    message_echoes: [{ id: 'wamid.2', from: '923111555426', to: '923001234567', timestamp: '1764662460', type: 'text', text: { body: 'Rs 50 lakh' } }],
  });
  assert.equal(plan.messages[0].data.direction, 'out');
  assert.equal(plan.messages[0].data.source, 'business_app');
  assert.equal(plan.chats[0].conversationId, '111_923001234567');
});

test('delivery statuses only touch the message, never a chat', () => {
  const plan = planChange('waba1', 'messages', { ...META, statuses: [{ id: 'wamid.2', status: 'read', timestamp: '1764662500' }] });
  assert.equal(plan.messages.length, 1);
  assert.deepEqual(Object.keys(plan.messages[0].data).sort(), ['status', 'statusAt']);
  assert.equal(plan.chats.length, 0);
});

test('a photo is marked for archiving to Storage before Meta deletes it', () => {
  const plan = planChange('waba1', 'messages', {
    ...META,
    messages: [{ id: 'wamid.3', from: '923001234567', timestamp: '1764662400', type: 'image', image: { id: '999', mime_type: 'image/jpeg', caption: 'map' } }],
  });
  assert.deepEqual(plan.messages[0].archive, { mediaId: '999', phoneNumberId: '111' });
  assert.equal(plan.messages[0].data.archivePending, true);
  assert.equal(plan.chats[0].lastMessage, 'map');
});

test('an edit changes the original and keeps the old wording; a delete marks it revoked', () => {
  const edit = planChange('waba1', 'messages', {
    ...META,
    messages: [{ id: 'wamid.e', from: '923001234567', timestamp: '1764662400', type: 'edit', edit: { original_message_id: 'wamid.1', message: { type: 'text', text: { body: 'Plot size?' } } } }],
  });
  const original = edit.messages.find((m) => m.id === 'wamid.1')!;
  assert.equal(original.data.editedText, 'Plot size?');
  assert.equal(original.data.text, undefined, 'the original text is left alone');
  assert.equal(original.edit?.text, 'Plot size?');
  assert.ok(edit.messages.find((m) => m.id === 'wamid.e'), 'the edit itself is kept as a record');
  assert.equal(edit.chats.length, 0, 'an edit does not move the chat');

  const revoke = planChange('waba1', 'messages', {
    ...META,
    messages: [{ id: 'wamid.r', from: '923001234567', timestamp: '1764662400', type: 'revoke', revoke: { original_message_id: 'wamid.1' } }],
  });
  assert.equal(revoke.messages.find((m) => m.id === 'wamid.1')!.data.revoked, true);
});

test('history moves each chat once, to its newest imported message, and never counts unread', () => {
  const plan = planChange('waba1', 'history', {
    ...META,
    history: [{
      metadata: { progress: 40 },
      threads: [{
        id: '923001234567',
        messages: [
          { id: 'h1', from: '923001234567', timestamp: '1700000000', type: 'text', text: { body: 'old' } },
          { id: 'h2', from: '923111555426', timestamp: '1700000500', type: 'text', text: { body: 'newest' } },
        ],
      }],
    }],
  });
  assert.equal(plan.messages.length, 2);
  assert.equal(plan.chats.length, 0, 'history never goes through the unread path');
  assert.equal(plan.history.length, 1);
  assert.equal(plan.history[0].lastMessage, 'newest');
  assert.equal(plan.history[0].direction, 'out');
  assert.deepEqual(plan.historyStatus, { phoneNumberId: '111', status: 'receiving: 40%' });
});

test('a declined history import is recorded on the number', () => {
  const plan = planChange('waba1', 'history', { ...META, history: [{ errors: [{ code: 2593109, message: 'User declined' }] }] });
  assert.deepEqual(plan.historyStatus, { phoneNumberId: '111', status: 'declined: User declined' });
});

test('contacts sync writes one contact per number, removals flagged', () => {
  const plan = planChange('waba1', 'smb_app_state_sync', {
    ...META,
    state_sync: [
      { contact: { phone_number: '923001234567', full_name: 'Imran' }, action: 'add' },
      { contact: { phone_number: '923009999999' }, action: 'remove' },
    ],
  });
  assert.equal(plan.contacts.length, 2);
  assert.equal(plan.contacts[0].id, '111_923001234567');
  assert.equal(plan.contacts[1].removed, true);
});

test('fields the monitor does not read produce nothing', () => {
  const plan = planChange('waba1', 'account_update', { ...META });
  assert.equal(mergePlans([plan]).messages.length, 0);
});

test('sort keys order by time, and the range covers exactly one chat', () => {
  const a = messageSortKey('111_92300', new Date(1000), 'x');
  const b = messageSortKey('111_92300', new Date(2000), 'a');
  assert.ok(a < b);
  const [from, to] = sortKeyRange('111_92300');
  assert.ok(a >= from && a <= to);
  assert.ok(!(messageSortKey('111_923001', new Date(1000), 'x') <= to && messageSortKey('111_923001', new Date(1000), 'x') >= from));
});

test('text is read from every message shape', () => {
  assert.equal(extractText({ type: 'reaction', reaction: { emoji: '👍' } }), '👍');
  assert.equal(extractText({ type: 'interactive', interactive: { button_reply: { title: 'Yes' } } }), 'Yes');
  assert.equal(extractText({ type: 'location', location: { latitude: 31.5, longitude: 74.3 } }), '31.5,74.3');
  assert.equal(extractText({ type: 'poll_new', poll_new: { title: 'Which plot?' } }), 'Which plot?');
});

test('awaiting means the customer spoke last and it is unread', () => {
  assert.equal(isAwaiting({ lastDirection: 'in', unread: 2 }), true);
  assert.equal(isAwaiting({ lastDirection: 'in', unread: 0 }), false);
  assert.equal(isAwaiting({ lastDirection: 'out', unread: 3 }), false);
});

test('previews name a media type rather than printing a bracket', () => {
  assert.equal(previewText('[image]'), 'Photo');
  assert.equal(previewText('hello [image]'), 'hello [image]');
  assert.equal(typeLabel('call_log'), 'Call log message');
});
