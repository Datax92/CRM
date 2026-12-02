"use client";

import { WhatsAppMonitor } from "@/components/whatsapp/WhatsAppMonitor";
import { useProtectedRoute } from "@/hooks/useProtectedRoute";

const ADMIN_ONLY = ["admin" as const];

/** Every chat on the team's connected WhatsApp numbers — admin only. */
export default function WhatsAppMonitorPage() {
  const { isAuthorized } = useProtectedRoute(ADMIN_ONLY);
  if (!isAuthorized) return null;
  return <WhatsAppMonitor />;
}
