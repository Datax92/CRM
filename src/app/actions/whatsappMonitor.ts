"use server";

/**
 * Connecting numbers to the WhatsApp monitor — admin only.
 *
 * A number is linked through **Coexistence**: it stays registered to the
 * WhatsApp Business app on the employee's phone, and the CRM app is subscribed
 * to its WhatsApp Business Account so `/api/webhooks/meta` receives its chats.
 * The number is never registered here — registering it would take it off the
 * phone, which is the opposite of what Coexistence is for.
 *
 * The number has to have been linked to Meta's Cloud API already (through Make
 * or Meta's own signup, which shows the employee a QR code in their app). The
 * admin pastes its WhatsApp account id (WABA id); this subscribes the CRM app to
 * it and lists its numbers into `waNumbers`. From then on its chats are recorded.
 */

import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/server";
import { requireAdmin } from "@/lib/firebase/serverAuth";
import { runAction, UserFacingError, type ActionResult } from "@/lib/actionResult";
import { forgetCached } from "@/lib/server/serverCache";
import { WA, graph, whatsappToken } from "@/lib/server/whatsappMonitor";
import { MONITOR_FIELDS } from "@/lib/whatsappMonitor";

/** The CRM app (Meta), which owns the webhook. Public; the env var wins. */
const APP_ID = process.env.META_APP_ID || "1983475865567694";

function requireToken(): string {
  const token = whatsappToken();
  if (!token) {
    throw new UserFacingError(
      "WHATSAPP_ACCESS_TOKEN is not set on the server. It is a system-user token of the CRM app with WhatsApp permissions — see the setup notes."
    );
  }
  return token;
}

export interface ConnectedNumber {
  phoneNumberId: string;
  displayNumber: string | null;
  label: string | null;
}

export async function connectWhatsAppNumber(
  token: string,
  input: { wabaId: string; label?: string; phoneNumberId?: string }
): Promise<ActionResult<ConnectedNumber[]>> {
  return runAction("connectWhatsAppNumber", async () => {
    const admin = await requireAdmin(token);
    const wabaId = String(input.wabaId ?? "").trim();
    if (!/^\d{6,}$/.test(wabaId)) throw new UserFacingError("That is not a WhatsApp account id — it is a long number, e.g. 106227469025089.");
    const access = requireToken();

    // Without this subscription Meta sends the number's chats nowhere.
    await graph(`${wabaId}/subscribed_apps`, { token: access, method: "POST" });

    const { data: phones = [] } = await graph<{ data?: Array<{ id: string; display_phone_number?: string; verified_name?: string }> }>(
      `${wabaId}/phone_numbers`,
      { token: access, query: { fields: "id,display_phone_number,verified_name" } }
    );
    const wanted = phones.filter((p) => !input.phoneNumberId || p.id === String(input.phoneNumberId));
    if (wanted.length === 0) throw new UserFacingError("Meta lists no phone number on that WhatsApp account.");

    const label = String(input.label ?? "").trim() || null;
    const out: ConnectedNumber[] = [];
    for (const p of wanted) {
      const ref = adminDb.collection(WA.numbers).doc(p.id);
      const existing = (await ref.get()).data() ?? {};
      await ref.set(
        {
          phoneNumberId: p.id,
          wabaId,
          displayNumber: p.display_phone_number ?? null,
          verifiedName: p.verified_name ?? null,
          label: label ?? existing.label ?? null,
          historySync: existing.historySync ?? null,
          connectedBy: admin.name || admin.email || admin.uid,
          connectedAt: existing.connectedAt ?? FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      out.push({ phoneNumberId: p.id, displayNumber: p.display_phone_number ?? null, label: label ?? existing.label ?? null });
    }
    forgetCached("waNumbers:");
    return out;
  });
}

/** Whose number this is, as the monitor shows it. */
export async function renameWhatsAppNumber(token: string, phoneNumberId: string, label: string): Promise<ActionResult> {
  return runAction("renameWhatsAppNumber", async () => {
    await requireAdmin(token);
    const ref = adminDb.collection(WA.numbers).doc(String(phoneNumberId));
    if (!(await ref.get()).exists) throw new UserFacingError("That number is not connected.");
    await ref.update({ label: String(label ?? "").trim() || null, updatedAt: FieldValue.serverTimestamp() });
  });
}

/**
 * Stops recording a number. Its chats so far are kept — they are the record
 * the admin asked for — and the app stays subscribed to the account, since
 * the company number shares it with the lead intake.
 */
export async function disconnectWhatsAppNumber(token: string, phoneNumberId: string): Promise<ActionResult> {
  return runAction("disconnectWhatsAppNumber", async () => {
    await requireAdmin(token);
    await adminDb.collection(WA.numbers).doc(String(phoneNumberId)).delete();
    forgetCached("waNumbers:");
  });
}

export interface MonitorSetup {
  tokenSet: boolean;
  /** The app's WhatsApp webhook fields, or an error reading them. */
  webhook: { active: boolean; callbackUrl: string | null; fields: string[]; missing: string[] } | { error: string };
}

/** What is still missing for the monitor to receive everything. */
export async function checkWhatsAppSetup(token: string): Promise<ActionResult<MonitorSetup>> {
  return runAction("checkWhatsAppSetup", async () => {
    await requireAdmin(token);
    const secret = process.env.META_APP_SECRET;
    let webhook: MonitorSetup["webhook"];
    if (!secret) {
      webhook = { error: "META_APP_SECRET is not set." };
    } else {
      try {
        const data = await graph<{ data?: Array<{ object: string; active: boolean; callback_url?: string; fields?: Array<{ name: string }> }> }>(
          `${APP_ID}/subscriptions`,
          { token: `${APP_ID}|${secret}` }
        );
        const waba = (data.data ?? []).find((s) => s.object === "whatsapp_business_account");
        const fields = (waba?.fields ?? []).map((f) => f.name);
        webhook = {
          active: Boolean(waba?.active),
          callbackUrl: waba?.callback_url ?? null,
          fields,
          missing: MONITOR_FIELDS.filter((f) => !fields.includes(f)),
        };
      } catch (err) {
        webhook = { error: (err as Error).message };
      }
    }
    return { tokenSet: Boolean(whatsappToken()), webhook };
  });
}

/**
 * Asks Meta for a number's chat history (up to ~6 months) and saved contacts.
 * Meta accepts each once, within 24 hours of linking, only from the app that
 * linked the number, and only if the employee agreed to share history when
 * scanning the QR code — so a refusal here is often expected, and is shown.
 */
export async function requestWhatsAppHistory(
  token: string,
  phoneNumberId: string
): Promise<ActionResult<{ history: string; contacts: string }>> {
  return runAction("requestWhatsAppHistory", async () => {
    await requireAdmin(token);
    const access = requireToken();
    const ask = async (type: string) => {
      try {
        await graph(`${phoneNumberId}/smb_app_data`, {
          token: access,
          method: "POST",
          body: { messaging_product: "whatsapp", sync_type: type },
        });
        return "requested";
      } catch (err) {
        return `failed: ${(err as Error).message}`;
      }
    };
    const contacts = await ask("smb_app_state_sync");
    const history = await ask("history");
    await adminDb.collection(WA.numbers).doc(String(phoneNumberId)).set(
      { historySync: history, contactsSync: contacts, updatedAt: FieldValue.serverTimestamp() },
      { merge: true }
    );
    return { history, contacts };
  });
}
