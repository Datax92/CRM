/**
 * Sample data for the WhatsApp monitor in a demo build (`NEXT_PUBLIC_DEMO_MODE`).
 * Fictional numbers and people; read-only, like every demo screen.
 */
import type { WaConversation, WaMessage, WaNumber } from '@/hooks/useWhatsAppMonitor';

const MIN = 60_000;
const now = Date.now();

export const DEMO_WA_NUMBERS: WaNumber[] = [
  { id: 'demo-num-1', displayNumber: '92 300 0000001', verifiedName: 'Sales Desk', label: 'Sana (Sales)', wabaId: null, historySync: 'requested', connectedAt: now - 20 * 86_400_000 },
  { id: 'demo-num-2', displayNumber: '92 300 0000002', verifiedName: 'Sales Desk 2', label: 'Bilal (Sales)', wabaId: null, historySync: null, connectedAt: now - 9 * 86_400_000 },
];

export const DEMO_WA_CONVERSATIONS: WaConversation[] = [
  { id: 'demo-num-1_923210000101', phoneNumberId: 'demo-num-1', businessNumber: '923000000001', customer: '923210000101', customerKey: '3210000101', customerName: 'Hamza Tariq', lastMessage: 'Can you send the payment plan?', lastDirection: 'in', lastAt: now - 4 * MIN, unread: 2 },
  { id: 'demo-num-1_923330000202', phoneNumberId: 'demo-num-1', businessNumber: '923000000001', customer: '923330000202', customerKey: '3330000202', customerName: 'Ayesha Noor', lastMessage: 'Site visit confirmed for Saturday 11am.', lastDirection: 'out', lastAt: now - 55 * MIN, unread: 0 },
  { id: 'demo-num-2_923450000303', phoneNumberId: 'demo-num-2', businessNumber: '923000000002', customer: '923450000303', customerKey: '3450000303', customerName: null, lastMessage: '[image]', lastDirection: 'in', lastAt: now - 3 * 60 * MIN, unread: 1 },
];

const msg = (conversationId: string, id: string, minutesAgo: number, direction: 'in' | 'out', text: string, extra: Partial<WaMessage> = {}): WaMessage => ({
  id, conversationId, direction, source: direction === 'in' ? 'customer' : 'business_app', type: 'text', text,
  editedText: null, revoked: false, viewOnce: false, media: null, saved: false, mediaError: null,
  status: direction === 'out' ? 'read' : null, timestamp: now - minutesAgo * MIN, sortKey: `${conversationId}~${minutesAgo}~${id}`,
  originalId: null, phoneNumberId: conversationId.split('_')[0], unsupportedType: null, errorText: null, ...extra,
});

export const DEMO_WA_MESSAGES: WaMessage[] = [
  msg('demo-num-1_923210000101', 'd1', 30, 'in', 'Assalam o Alaikum, I saw your ad for 5 marla plots.'),
  msg('demo-num-1_923210000101', 'd2', 25, 'out', 'Walaikum Assalam! Yes, plots are available in Block C. Total price is Rs 45 lakh.'),
  msg('demo-num-1_923210000101', 'd3', 6, 'in', 'Is there an installment option?', { editedText: 'Is there an installment option for 3 years?' }),
  msg('demo-num-1_923210000101', 'd4', 4, 'in', 'Can you send the payment plan?'),
  msg('demo-num-1_923330000202', 'd5', 90, 'in', 'We would like to see the site.'),
  msg('demo-num-1_923330000202', 'd6', 55, 'out', 'Site visit confirmed for Saturday 11am.'),
  msg('demo-num-2_923450000303', 'd7', 200, 'in', 'Price?', { revoked: true }),
  msg('demo-num-2_923450000303', 'd8', 180, 'in', '', { type: 'image', media: { id: '0', mimeType: 'image/jpeg', filename: null } }),
];
