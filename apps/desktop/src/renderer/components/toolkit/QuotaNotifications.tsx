import { useEffect } from "react";
import { useSetAtom } from "jotai";
import { getBridge } from "../../lib/bridge";
import { tr } from "../../lib/i18n";
import { notificationsAtom, type AppNotification } from "../../store/atoms";
import type { QuotaSnapshot } from "../../../main/toolkit/quota-assistant/types";

export function QuotaNotifications() {
  const setNotifications = useSetAtom(notificationsAtom);
  useEffect(() => {
    let alive = true;
    const receiptKey = "codeteams.quota.received.v1";
    let received = new Set<string>();
    try { const ids = JSON.parse(localStorage.getItem(receiptKey) || "[]"); if (Array.isArray(ids)) received = new Set(ids.filter(id => typeof id === "string")); } catch {}
    const receive = (s: QuotaSnapshot) => {
      if (!alive) return;
      const incoming = s.notices.filter(n => !received.has(n.id));
      if (!incoming.length) return;
      for (const n of incoming) received.add(n.id);
      try { localStorage.setItem(receiptKey, JSON.stringify([...received].slice(-100))); } catch {}
      setNotifications(previous => {
        const known = new Set(previous.map(n => n.id));
        const added: AppNotification[] = incoming.filter(n => !known.has(`quota-${n.id}`)).map(n => ({ id: `quota-${n.id}`, category: "toolkit", tone: "success", title: n.title, description: n.body, tag: "Codex", targetPath: "/toolkit", ctaLabel: tr("查看额度", "View quota"), createdAt: n.at, read: false }));
        return [...added, ...previous].slice(0, 50);
      });
    };
    const off = getBridge().quotaAssistant.onChanged(receive);
    void getBridge().quotaAssistant.get().then(receive).catch(() => {});
    return () => { alive = false; off(); };
  }, [setNotifications]);
  return null;
}
