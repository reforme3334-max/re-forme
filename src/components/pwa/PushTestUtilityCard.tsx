import React, { useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  RefreshCw,
  Send,
  Smartphone,
  AlertTriangle,
  Wifi,
  PlusCircle,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import {
  enableLocalNotificationsOnly,
  ensurePushSubscription,
  ensureStaffPushSubscription,
  getStaffPushStatus,
  getVapidPublicKey,
  notifyStaffViaPush,
  sendServerTestPush,
  showServiceWorkerNotification,
  ServerPushSendResult,
} from '../../lib/pwaServiceWorker';
import { sendPatientNotification } from '../../lib/patientNotificationsService';

interface PushSubscriptionEntry {
  endpoint: string;
  createdAt?: string;
  userAgent?: string;
}

interface SubscribedPatientOption {
  patientId: string;
  fullName: string;
  telephone: string;
  subscriptions: PushSubscriptionEntry[];
}

interface PushTestUtilityCardProps {
  patients: any[];
  onRefreshData?: () => Promise<void> | void;
}

function extractPushSubscriptions(rawNotes: any): PushSubscriptionEntry[] {
  let obj: any = null;
  if (typeof rawNotes === 'string' && rawNotes.trim().startsWith('{')) {
    try {
      obj = JSON.parse(rawNotes);
    } catch {
      obj = null;
    }
  } else if (rawNotes && typeof rawNotes === 'object' && !Array.isArray(rawNotes)) {
    obj = rawNotes;
  }
  if (!obj || !Array.isArray(obj.pushSubscriptions)) return [];
  return obj.pushSubscriptions.filter(
    (s: any) => s && typeof s.endpoint === 'string' && s.endpoint.startsWith('https://')
  );
}

function getEndpointHostLabel(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    if (url.hostname.includes('fcm.googleapis.com')) return 'Google FCM (Android / Chrome)';
    if (url.hostname.includes('push.apple.com')) return 'Apple Web Push (iOS / Safari)';
    if (url.hostname.includes('mozilla.com')) return 'Mozilla Push (Firefox)';
    if (url.hostname.includes('windows.com')) return 'Windows WNS (Edge)';
    return url.hostname;
  } catch {
    return 'Service Push';
  }
}

export function PushTestUtilityCard({ patients, onRefreshData }: PushTestUtilityCardProps) {
  const [vapidStatus, setVapidStatus] = useState<{
    loading: boolean;
    configured: boolean;
    hasPublicKey: boolean;
    apiReachable: boolean;
  }>({ loading: true, configured: false, hasPublicKey: false, apiReachable: true });

  const [selectedPatientId, setSelectedPatientId] = useState<string>('');
  const [title, setTitle] = useState<string>('Test Notification ReForme Center');
  const [body, setBody] = useState<string>(
    'Ceci est une notification de test pour vérifier la réception push PWA sur votre appareil.'
  );
  const [targetUrl, setTargetUrl] = useState<string>('/#espace-patient');
  const [alsoLogToPortal, setAlsoLogToPortal] = useState<boolean>(false);

  const [sending, setSending] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [lastResult, setLastResult] = useState<(ServerPushSendResult & { sentAt: string }) | null>(
    null
  );

  // Quick device-binding helper so an admin can subscribe their own test device immediately
  const [showQuickSubscribe, setShowQuickSubscribe] = useState<boolean>(false);
  const [bindPatientId, setBindPatientId] = useState<string>('');
  const [bindingDevice, setBindingDevice] = useState<boolean>(false);
  const [bindFeedback, setBindFeedback] = useState<string>('');

  // Staff background push verification
  const [staffSubCount, setStaffSubCount] = useState<number>(0);
  const [staffPushBusy, setStaffPushBusy] = useState<boolean>(false);
  const [staffPushFeedback, setStaffPushFeedback] = useState<string>('');

  const loadVapidStatus = async (forceRefresh = false) => {
    setVapidStatus((prev) => ({ ...prev, loading: true }));
    const [info, staffInfo] = await Promise.all([
      getVapidPublicKey(forceRefresh),
      getStaffPushStatus(forceRefresh),
    ]);
    setVapidStatus({
      loading: false,
      configured: info.serverConfigured,
      hasPublicKey: Boolean(info.publicKey),
      apiReachable: info.apiReachable,
    });
    setStaffSubCount(staffInfo.subscriptionCount);
  };

  useEffect(() => {
    void loadVapidStatus();
  }, []);

  const subscribedPatients = useMemo<SubscribedPatientOption[]>(() => {
    const byPersonKey = new Map<string, SubscribedPatientOption>();

    for (const pat of patients || []) {
      const subs = extractPushSubscriptions(pat.notes_antecedents);
      if (subs.length === 0) continue;

      const phoneTail = String(pat.telephone || '').replace(/\D/g, '').slice(-8);
      const normName = `${String(pat.prenom || '').trim().toLowerCase()}|${String(
        pat.nom || ''
      )
        .trim()
        .toLowerCase()}`;
      const personKey =
        phoneTail.length === 8 && !/^0+$/.test(phoneTail) ? `tel:${phoneTail}` : `name:${normName}`;

      const existing = byPersonKey.get(personKey);
      if (!existing) {
        byPersonKey.set(personKey, {
          patientId: pat.id,
          fullName: `${pat.prenom || ''} ${pat.nom || ''}`.trim() || 'Patient',
          telephone: pat.telephone || '',
          subscriptions: [...subs],
        });
      } else {
        const seenEndpoints = new Set(existing.subscriptions.map((s) => s.endpoint));
        for (const s of subs) {
          if (!seenEndpoints.has(s.endpoint)) {
            seenEndpoints.add(s.endpoint);
            existing.subscriptions.push(s);
          }
        }
      }
    }

    return Array.from(byPersonKey.values()).sort((a, b) =>
      a.fullName.localeCompare(b.fullName, 'fr')
    );
  }, [patients]);

  const sortedAllPatients = useMemo(() => {
    return [...(patients || [])].sort((a, b) =>
      `${a.prenom || ''} ${a.nom || ''}`.localeCompare(`${b.prenom || ''} ${b.nom || ''}`, 'fr')
    );
  }, [patients]);

  useEffect(() => {
    if (subscribedPatients.length === 0) {
      setSelectedPatientId('');
      return;
    }
    const stillExists = subscribedPatients.some((p) => p.patientId === selectedPatientId);
    if (!stillExists) {
      setSelectedPatientId(subscribedPatients[0].patientId);
    }
  }, [subscribedPatients, selectedPatientId]);

  useEffect(() => {
    if (!bindPatientId && sortedAllPatients.length > 0) {
      setBindPatientId(sortedAllPatients[0].id);
    }
  }, [sortedAllPatients, bindPatientId]);

  const selectedSubscribed = useMemo(
    () => subscribedPatients.find((p) => p.patientId === selectedPatientId) || null,
    [subscribedPatients, selectedPatientId]
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadVapidStatus(true), onRefreshData?.()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSendTestPush = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId || !title.trim() || !body.trim()) return;

    setSending(true);
    setLastResult(null);
    try {
      let result: ServerPushSendResult;
      if (alsoLogToPortal) {
        const res = await sendPatientNotification({
          patientId: selectedPatientId,
          patientTelephone: selectedSubscribed?.telephone,
          type: 'general',
          title: title.trim(),
          message: body.trim(),
          createdBy: 'Test Admin PWA',
        });
        result = {
          ok: res.success,
          configured: Boolean(res.pushConfigured ?? vapidStatus.configured),
          sent: Number(res.pushSent || 0),
          failed: 0,
          pruned: 0,
          error: res.error,
        };
      } else {
        result = await sendServerTestPush({
          patientId: selectedPatientId,
          title: title.trim(),
          body: body.trim(),
          url: targetUrl,
          tag: `admin-test-${Date.now()}`,
        });
      }

      setLastResult({
        ...result,
        sentAt: new Date().toLocaleTimeString('fr-FR', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      });

      if (result.pruned > 0) {
        await onRefreshData?.();
      }
    } finally {
      setSending(false);
    }
  };

  const handleBindCurrentDevice = async () => {
    if (!bindPatientId) return;
    setBindingDevice(true);
    setBindFeedback('');
    try {
      const res = await ensurePushSubscription(bindPatientId);
      if (res.permission === 'unsupported') {
        setBindFeedback("Ce navigateur ne supporte pas l'API Notifications.");
      } else if (res.permission === 'denied') {
        setBindFeedback(
          "Les notifications sont bloquées pour ce site dans votre navigateur. Autorisez-les dans les paramètres du site."
        );
      } else if (!res.serverSynced) {
        setBindFeedback(
          res.error ||
            (!res.apiReachable
              ? 'Permission accordée en mode navigateur local (le serveur /api/push n’est pas actif sur cet hébergement statique).'
              : !res.serverConfigured
              ? 'Permission accordée, mais les clés VAPID serveur ne sont pas encore configurées.'
              : "Permission accordée, mais l'abonnement serveur n'a pas pu être enregistré.")
        );
      } else {
        setBindFeedback('Cet appareil est maintenant abonné ! Vous pouvez envoyer un test.');
        await onRefreshData?.();
        setSelectedPatientId(bindPatientId);
        setShowQuickSubscribe(false);
      }
    } finally {
      setBindingDevice(false);
    }
  };

  const handleEnableAndTestStaffPush = async (sendTest: boolean) => {
    setStaffPushBusy(true);
    setStaffPushFeedback('');
    try {
      // If server Web Push + VAPID aren't active on this static host, seamlessly enable & test local SW notifications
      if (!vapidStatus.apiReachable || !vapidStatus.configured) {
        const localRes = await enableLocalNotificationsOnly();
        if (localRes.permission === 'unsupported') {
          setStaffPushFeedback("Ce navigateur ne supporte pas l'API Notifications.");
          return;
        }
        if (localRes.permission === 'denied') {
          setStaffPushFeedback(
            'Les notifications sont bloquées dans ce navigateur. Autorisez-les dans les paramètres du site.'
          );
          return;
        }
        if (!sendTest) {
          setStaffPushFeedback(
            'Notifications navigateur activées sur cet appareil ! Les alertes RDV et EVA apparaîtront en temps réel.'
          );
          return;
        }
        const shown = await showServiceWorkerNotification(
          'Test Cabinet — ReForme Center ✓',
          'Les notifications locales Service Worker fonctionnent correctement sur cet appareil.',
          `staff-local-test-${Date.now()}`,
          '/#agenda'
        );
        setStaffPushFeedback(
          shown
            ? 'Notification de test envoyée via le Service Worker sur cet appareil !'
            : "Permission accordée, mais le navigateur n'a pas pu afficher la notification (vérifiez les réglages système)."
        );
        return;
      }

      const subRes = await ensureStaffPushSubscription();
      if (subRes.permission === 'unsupported') {
        setStaffPushFeedback("Ce navigateur ne supporte pas les notifications push.");
        return;
      }
      if (subRes.permission === 'denied') {
        setStaffPushFeedback(
          'Les notifications sont bloquées dans ce navigateur. Autorisez-les dans les paramètres du site.'
        );
        return;
      }
      if (!subRes.serverSynced) {
        setStaffPushFeedback(
          subRes.error || "Impossible d'enregistrer cet appareil côté serveur."
        );
        return;
      }
      setStaffSubCount(Math.max(1, subRes.subscriptionCount));

      if (!sendTest) {
        setStaffPushFeedback(
          'Cet appareil cabinet est activé ! Vous recevrez les demandes RDV même app fermée.'
        );
        return;
      }

      const pushRes = await notifyStaffViaPush({
        alertType: 'rdv_request',
        title: 'Test Cabinet — Notification arrière-plan ✓',
        body: 'Les demandes RDV, reports et alertes EVA apparaîtront même si ReForme est fermé.',
        url: '/#agenda',
        tag: `staff-test-${Date.now()}`,
      });
      if (pushRes.ok && pushRes.sent > 0) {
        setStaffPushFeedback(
          `Push cabinet envoyé à ${pushRes.sent} appareil(s). Fermez l'app et vérifiez la réception !`
        );
      } else {
        setStaffPushFeedback(
          pushRes.error || `Envoi terminé (${pushRes.sent} reçu, ${pushRes.reason || '0'}).`
        );
      }
    } finally {
      setStaffPushBusy(false);
    }
  };

  const localPermissionGranted =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    window.Notification.permission === 'granted';

  return (
    <div className="mt-4">
      <Card className="border-0 shadow-sm border-t-4 border-t-emerald-500">
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2 text-slate-800">
                <BellRing className="h-5 w-5 text-emerald-600" />
                Test Push PWA (Vérification Serveur)
              </CardTitle>
              <p className="text-xs text-slate-500 mt-0.5">
                Envoyez une notification push manuelle à un patient abonné pour valider le bon
                fonctionnement du Service Worker et des clés VAPID.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ${
                  vapidStatus.loading
                    ? 'bg-slate-50 text-slate-500 border-slate-200'
                    : vapidStatus.apiReachable && vapidStatus.configured
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : !vapidStatus.apiReachable
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200'
                }`}
              >
                <Wifi className="h-3.5 w-3.5" />
                {vapidStatus.loading
                  ? 'Vérification...'
                  : vapidStatus.apiReachable && vapidStatus.configured
                  ? 'VAPID Serveur Actif'
                  : !vapidStatus.apiReachable
                  ? localPermissionGranted
                    ? 'Mode Local PWA Actif'
                    : 'Mode Local (Navigateur)'
                  : 'Clés VAPID à configurer'}
              </span>

              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
                <Smartphone className="h-3.5 w-3.5 text-slate-500" />
                {subscribedPatients.length} abonné{subscribedPatients.length > 1 ? 's' : ''}
              </span>

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={refreshing}
                onClick={handleRefresh}
                className="h-7 px-2.5 text-xs font-semibold gap-1"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                Actualiser
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {subscribedPatients.length === 0 ? (
            <div className="p-4 rounded-xl bg-slate-50 border border-dashed border-slate-200 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-4 w-4 text-amber-500 mt-0.5 shrink-0" />
                <div className="text-xs text-slate-600 space-y-1">
                  <p className="font-bold text-slate-800">
                    Aucun appareil abonné pour le moment
                  </p>
                  <p>
                    Pour qu&apos;un patient reçoive des notifications push, il doit ouvrir son
                    Portail Patient, cliquer sur la cloche 🔔 puis sur <strong>Activer</strong>.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSendTestPush} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Patient abonné destinataire
                  </label>
                  <select
                    value={selectedPatientId}
                    onChange={(e) => setSelectedPatientId(e.target.value)}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {subscribedPatients.map((item) => (
                      <option key={item.patientId} value={item.patientId}>
                        {item.fullName}
                        {item.telephone ? ` (${item.telephone})` : ''} —{' '}
                        {item.subscriptions.length} appareil
                        {item.subscriptions.length > 1 ? 's' : ''}
                      </option>
                    ))}
                  </select>

                  {selectedSubscribed && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {selectedSubscribed.subscriptions.map((sub, idx) => (
                        <span
                          key={sub.endpoint}
                          className="text-[11px] bg-emerald-50 text-emerald-800 border border-emerald-200/80 px-2 py-0.5 rounded-md font-medium"
                        >
                          Appareil {idx + 1} : {getEndpointHostLabel(sub.endpoint)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Page ouverte au clic
                  </label>
                  <select
                    value={targetUrl}
                    onChange={(e) => setTargetUrl(e.target.value)}
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    <option value="/#espace-patient">Portail Patient (/#espace-patient)</option>
                    <option value="/#dashboard">Tableau de bord (/#dashboard)</option>
                    <option value="/#agenda">Agenda (/#agenda)</option>
                  </select>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] text-slate-400 font-medium">Modèles :</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTitle('Test Notification ReForme Center');
                        setBody(
                          'Ceci est une notification de test pour vérifier la réception push PWA sur votre appareil.'
                        );
                      }}
                      className="text-[11px] font-semibold text-slate-600 hover:text-emerald-700 bg-slate-100 hover:bg-emerald-50 px-2 py-0.5 rounded-md transition-colors"
                    >
                      Test standard
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTitle('Rappel de votre séance ReForme');
                        setBody(
                          'Votre séance de kinésithérapie approche. Pensez à remplir votre score EVA avant votre arrivée.'
                        );
                      }}
                      className="text-[11px] font-semibold text-slate-600 hover:text-blue-700 bg-slate-100 hover:bg-blue-50 px-2 py-0.5 rounded-md transition-colors"
                    >
                      Rappel RDV
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTitle('Évaluez votre douleur (EVA)');
                        setBody(
                          'Prenez 10 secondes pour noter votre niveau de douleur du jour (1 à 10) dans votre Espace Patient.'
                        );
                      }}
                      className="text-[11px] font-semibold text-slate-600 hover:text-rose-700 bg-slate-100 hover:bg-rose-50 px-2 py-0.5 rounded-md transition-colors"
                    >
                      Suivi EVA
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Titre de la notification
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={140}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Titre de la notification..."
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">Message</label>
                  <input
                    type="text"
                    required
                    maxLength={500}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="Contenu du message push..."
                    className="w-full h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={alsoLogToPortal}
                    onChange={(e) => setAlsoLogToPortal(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  Enregistrer aussi ce message dans l&apos;historique du Portail Patient
                </label>

                <Button
                  type="submit"
                  disabled={sending || !selectedPatientId || !vapidStatus.configured}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 h-9 rounded-xl gap-2"
                >
                  <Send className="h-4 w-4" />
                  {sending ? 'Envoi push en cours...' : 'Envoyer la notification push'}
                </Button>
              </div>
            </form>
          )}

          {lastResult && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-start gap-2.5 ${
                lastResult.ok && lastResult.sent > 0
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              {lastResult.ok && lastResult.sent > 0 ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
              )}
              <div className="space-y-0.5">
                <p className="font-bold">
                  {lastResult.error
                    ? `Échec de l'envoi : ${lastResult.error}`
                    : lastResult.sent > 0
                    ? `Notification push envoyée à ${lastResult.sent} appareil(s) (${lastResult.sentAt})`
                    : `Aucun appareil joignable (${lastResult.reason || '0 envoyé'})`}
                </p>
                {!lastResult.error && (
                  <p className="text-[11px] opacity-85">
                    Envoyés : {lastResult.sent} • Échecs : {lastResult.failed} • Abonnements expirés
                    nettoyés : {lastResult.pruned}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Staff/Admin background push testing */}
          <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-200/80 space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                  <BellRing className="h-3.5 w-3.5 text-indigo-600" />
                  Notifications Cabinet / Admin (même app fermée)
                </p>
                <p className="text-[11px] text-indigo-800/80 mt-0.5">
                  Active et teste la réception des nouvelles demandes RDV &amp; alertes EVA sur vos appareils secrétariat/kiné ({staffSubCount} appareil{staffSubCount > 1 ? 's' : ''} cabinet actif{staffSubCount > 1 ? 's' : ''}).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={staffPushBusy}
                  onClick={() => handleEnableAndTestStaffPush(false)}
                  className="h-8 px-2.5 text-xs font-bold bg-white border-indigo-200 text-indigo-800 hover:bg-indigo-100 rounded-lg"
                >
                  Activer cet appareil
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={staffPushBusy}
                  onClick={() => handleEnableAndTestStaffPush(true)}
                  className="h-8 px-3 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg gap-1.5"
                >
                  <Send className="h-3.5 w-3.5" />
                  {staffPushBusy
                    ? 'Envoi...'
                    : vapidStatus.apiReachable && vapidStatus.configured
                    ? 'Tester Push Cabinet'
                    : 'Tester Notification'}
                </Button>
              </div>
            </div>
            {!vapidStatus.loading && (!vapidStatus.apiReachable || !vapidStatus.configured) && (
              <p className="text-[11px] font-medium text-indigo-900/80 bg-white/70 border border-indigo-200/80 rounded-lg px-2.5 py-1.5">
                {!vapidStatus.apiReachable
                  ? "Hébergement statique détecté : les alertes navigateur / Service Worker fonctionnent en direct dès que l'app est ouverte. Pour les push application complètement fermée, utilisez le mode serveur avec VAPID."
                  : 'API serveur détectée : renseignez VAPID_PUBLIC_KEY et VAPID_PRIVATE_KEY dans vos variables d’environnement pour activer les push en arrière-plan.'}
              </p>
            )}
            {staffPushFeedback && (
              <p className="text-xs font-medium text-indigo-900 bg-white/80 border border-indigo-200 rounded-lg px-2.5 py-1.5">
                {staffPushFeedback}
              </p>
            )}
          </div>

          {/* Quick self-subscription helper for immediate admin verification */}
          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => {
                setShowQuickSubscribe((v) => !v);
                setBindFeedback('');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-emerald-700 transition-colors"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              {showQuickSubscribe
                ? 'Masquer l’abonnement de cet appareil'
                : 'Abonner cet appareil à une fiche patient pour tester'}
            </button>

            {showQuickSubscribe && (
              <div className="mt-3 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <p className="text-xs text-slate-600">
                  Associe ce navigateur/téléphone à une fiche patient afin de recevoir et tester les
                  notifications push directement sur cet écran.
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={bindPatientId}
                    onChange={(e) => setBindPatientId(e.target.value)}
                    className="flex-1 h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-800"
                  >
                    {sortedAllPatients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.prenom} {p.nom} {p.telephone ? `(${p.telephone})` : ''}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    size="sm"
                    disabled={bindingDevice || !bindPatientId}
                    onClick={handleBindCurrentDevice}
                    className="h-9 px-3 text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white rounded-xl shrink-0"
                  >
                    {bindingDevice ? 'Abonnement...' : 'Abonner cet appareil'}
                  </Button>
                </div>
                {bindFeedback && (
                  <p className="text-xs font-medium text-slate-700">{bindFeedback}</p>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
