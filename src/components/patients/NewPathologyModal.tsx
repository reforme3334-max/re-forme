import React, { useState, useEffect } from 'react';
import {
  Activity,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Plus,
  Trash2,
  Archive,
  Clock,
  Stethoscope,
} from 'lucide-react';
import { Modal } from '../ui/modal';
import { Button } from '../ui/button';
import { DualMotifSelector } from '../motifs/DualMotifSelector';
import { STANDARD_MOTIFS } from '../../lib/motifUtils';
import { getMoroccoTodayStr } from '../../lib/timeUtils';
import {
  addNewPathologyForPatient,
  getActivePathologySummary,
  NewScheduledSessionInput,
} from '../../lib/pathologyUtils';
import { supabase } from '../../lib/supabaseClient';
import { invalidateClinicDatasets } from '../../lib/clinicDataCache';
import {
  pathologyFormSchema,
  appointmentRequestSchema,
  formatZodError,
} from '../../lib/validationSchemas';

interface NewPathologyModalProps {
  isOpen: boolean;
  onClose: () => void;
  patient: any;
  appointments: any[];
  treatments: any[];
  therapists?: any[];
  availableMotifs?: string[];
  canEditSessionCount: boolean;
  onSuccess?: () => void | Promise<void>;
}

const COMMON_PATHOLOGY_SUGGESTIONS = [
  'Lombalgie',
  'Cervicalgie',
  'Entorse cheville',
  'Tendinite épaule',
  'Gonarthrose / Genou',
  'Rééducation post-opératoire',
  'Sciatique',
  'Lésion musculaire',
];

export function NewPathologyModal({
  isOpen,
  onClose,
  patient,
  appointments,
  treatments,
  therapists = [],
  availableMotifs = STANDARD_MOTIFS,
  canEditSessionCount,
  onSuccess,
}: NewPathologyModalProps) {
  const [motif, setMotif] = useState('');
  const [nombreSeances, setNombreSeances] = useState<number>(10);
  const [dateDebut, setDateDebut] = useState(getMoroccoTodayStr());
  const [medecinPrescripteur, setMedecinPrescripteur] = useState('');
  const [archivePrevious, setArchivePrevious] = useState(true);

  const [scheduleNow, setScheduleNow] = useState(false);
  const [plannedSessions, setPlannedSessions] = useState<NewScheduledSessionInput[]>([
    {
      date: getMoroccoTodayStr(),
      time: '09:00',
      motif: 'Séance de bilan',
      therapistId: '',
      statut: 'Confirmé',
    },
  ]);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | ''; text: string }>({
    type: '',
    text: '',
  });

  useEffect(() => {
    if (isOpen) {
      setMotif('');
      setNombreSeances(10);
      setDateDebut(getMoroccoTodayStr());
      setMedecinPrescripteur('');
      setArchivePrevious(true);
      setScheduleNow(false);
      setPlannedSessions([
        {
          date: getMoroccoTodayStr(),
          time: '09:00',
          motif: 'Séance de bilan',
          therapistId: '',
          statut: 'Confirmé',
        },
      ]);
      setFeedback({ type: '', text: '' });
    }
  }, [isOpen, patient?.id]);

  if (!patient) return null;

  const summary = getActivePathologySummary(patient, appointments, treatments);
  const hasPrevious =
    Boolean(summary.activeEpisode) ||
    Boolean(patient.pathologie && String(patient.pathologie).trim());

  const handleAddSessionRow = () => {
    const last = plannedSessions[plannedSessions.length - 1];
    let nextDate = last?.date || getMoroccoTodayStr();
    if (last?.date) {
      try {
        const d = new Date(`${last.date}T12:00:00`);
        d.setDate(d.getDate() + 2);
        // Skip Sunday
        if (d.getDay() === 0) d.setDate(d.getDate() + 1);
        nextDate = d.toISOString().split('T')[0];
      } catch {}
    }
    setPlannedSessions((prev) => [
      ...prev,
      {
        date: nextDate,
        time: last?.time || '09:00',
        motif: 'Kinésithérapie classique',
        therapistId: last?.therapistId || '',
        statut: last?.statut || 'Confirmé',
      },
    ]);
  };

  const handleRemoveSessionRow = (idx: number) => {
    setPlannedSessions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUpdateSessionRow = (
    idx: number,
    patch: Partial<NewScheduledSessionInput>
  ) => {
    setPlannedSessions((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, ...patch } : row))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedPath = pathologyFormSchema.safeParse({
      motif,
      nombre_seances_prescrites: canEditSessionCount ? Number(nombreSeances) : 10,
      date_debut: dateDebut,
      medecin_prescripteur: medecinPrescripteur,
    });
    if (!parsedPath.success) {
      setFeedback({ type: 'error', text: formatZodError(parsedPath.error) });
      return;
    }
    if (scheduleNow) {
      if (plannedSessions.length > 30) {
        setFeedback({ type: 'error', text: 'Maximum 30 séances planifiées simultanément.' });
        return;
      }
      for (const row of plannedSessions) {
        const parsedRow = appointmentRequestSchema.safeParse({
          date: row.date,
          time: row.time,
          motif: row.motif,
        });
        if (!parsedRow.success) {
          setFeedback({ type: 'error', text: formatZodError(parsedRow.error) });
          return;
        }
      }
    }

    setSaving(true);
    setFeedback({ type: '', text: '' });

    try {
      // Ensure any custom motifs used in scheduled sessions are registered in seance_motifs
      if (scheduleNow) {
        for (const row of plannedSessions) {
          const parts = (row.motif || '')
            .split(/\s*(?:\+|\/|&)\s*/)
            .map((p) => p.trim())
            .filter(Boolean);
          for (const part of parts) {
            if (!availableMotifs.some((m) => m.toLowerCase() === part.toLowerCase())) {
              await supabase.from('seance_motifs').insert([{ nom: part }]);
            }
          }
        }
      }

      const result = await addNewPathologyForPatient({
        patient,
        existingAppointments: appointments,
        existingTreatments: treatments,
        newMotif: motif,
        newNombreSeances: nombreSeances,
        dateDebut,
        medecinPrescripteur,
        archivePrevious,
        canEditSessionCount,
        newSessions: scheduleNow ? plannedSessions : [],
      });

      if (!result.success) {
        setFeedback({ type: 'error', text: result.error || 'Erreur lors de la sauvegarde.' });
        setSaving(false);
        return;
      }

      invalidateClinicDatasets('patients', 'treatments', 'appointments', 'motifs');

      const sessionsText =
        result.createdAppointmentsCount && result.createdAppointmentsCount > 0
          ? ` avec ${result.createdAppointmentsCount} séance(s) planifiée(s)`
          : '';
      setFeedback({
        type: 'success',
        text: `Nouvelle pathologie « ${motif.trim()} » ajoutée${sessionsText} !`,
      });

      if (onSuccess) {
        await onSuccess();
      }

      setTimeout(() => {
        setSaving(false);
        onClose();
      }, 900);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Erreur inattendue.' });
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={`Nouvelle Pathologie — ${patient.prenom || ''} ${patient.nom || ''}`.trim()}
      maxWidth="2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {feedback.text && (
          <div
            className={`p-3 rounded-xl text-sm flex items-center gap-2 font-medium ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                : 'bg-rose-50 text-rose-800 border border-rose-200'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Current / Ancient pathology banner */}
        {hasPrevious && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700 uppercase tracking-wider">
                <Archive className="h-4 w-4 text-amber-600 shrink-0" />
                <span>Ancienne pathologie actuelle</span>
              </div>
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700 tabular-nums">
                {summary.activePerformedCount} / {summary.activePrescribedCount || '—'} séance(s)
              </span>
            </div>
            <p className="text-sm font-bold text-slate-900">
              {summary.activePathologyName}
            </p>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer pt-0.5">
              <input
                type="checkbox"
                checked={archivePrevious}
                onChange={(e) => setArchivePrevious(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
              />
              <span>
                <strong className="text-slate-900">
                  Archiver cette ancienne pathologie comme terminée
                </strong>{' '}
                et démarrer le compteur de séances de la nouvelle pathologie à{' '}
                <strong className="text-primary-700">0 / {canEditSessionCount ? nombreSeances || 1 : 10}</strong>
                . (L'historique des anciennes séances reste conservé dans le dossier.)
              </span>
            </label>
          </div>
        )}

        {/* New Pathology Fields */}
        <div className="space-y-2">
          <label className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
            <Stethoscope className="h-4 w-4 text-primary-600" />
            <span>Nouvelle Pathologie / Diagnostic *</span>
          </label>
          <input
            type="text"
            required
            placeholder="Ex: Entorse cheville gauche, Tendinopathie épaule..."
            value={motif}
            onChange={(e) => setMotif(e.target.value)}
            className="w-full p-2.5 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none"
          />
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {COMMON_PATHOLOGY_SUGGESTIONS.map((sugg) => (
              <button
                key={sugg}
                type="button"
                onClick={() => setMotif(sugg)}
                className={`px-2 py-0.5 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                  motif.trim().toLowerCase() === sugg.toLowerCase()
                    ? 'bg-primary-600 text-white border-primary-600'
                    : 'bg-slate-50 hover:bg-primary-50 text-slate-600 hover:text-primary-700 border-slate-200'
                }`}
              >
                {sugg}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
              Nouvelles séances prescrites
            </label>
            {canEditSessionCount ? (
              <div className="space-y-1.5">
                <input
                  type="number"
                  min={1}
                  required
                  value={nombreSeances}
                  onChange={(e) => setNombreSeances(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  className="w-full p-2.5 border border-slate-200 rounded-xl text-sm font-bold text-slate-900 focus:ring-2 focus:ring-primary-500 outline-none"
                />
                <div className="flex flex-wrap gap-1">
                  {[5, 10, 12, 15, 20, 30].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setNombreSeances(preset)}
                      className={`px-2 py-0.5 rounded text-[11px] font-bold border cursor-pointer ${
                        nombreSeances === preset
                          ? 'bg-primary-600 text-white border-primary-600'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <input
                type="text"
                disabled
                value="10 séances (Admin / Secrétaire)"
                className="w-full p-2.5 border border-slate-200 rounded-xl bg-slate-100 text-slate-500 text-xs font-semibold cursor-not-allowed"
              />
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
              Date de début
            </label>
            <input
              type="date"
              required
              value={dateDebut}
              onChange={(e) => setDateDebut(e.target.value)}
              className="w-full p-2.5 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 focus:ring-2 focus:ring-primary-500 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
              Médecin prescripteur
            </label>
            <input
              type="text"
              placeholder="Ex: Dr. Benali"
              value={medecinPrescripteur}
              onChange={(e) => setMedecinPrescripteur(e.target.value)}
              className="w-full p-2.5 border border-slate-200 rounded-xl text-sm text-slate-900 focus:ring-2 focus:ring-primary-500 outline-none"
            />
          </div>
        </div>

        {/* Optional immediate scheduling of new sessions */}
        <div className="rounded-xl border border-primary-200 bg-primary-50/40 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 cursor-pointer text-sm font-bold text-primary-900">
              <input
                type="checkbox"
                checked={scheduleNow}
                onChange={(e) => setScheduleNow(e.target.checked)}
                className="h-4 w-4 rounded border-primary-300 text-primary-600 focus:ring-primary-500"
              />
              <Calendar className="h-4 w-4 text-primary-600" />
              <span>Planifier les nouvelles séances (RDV) maintenant</span>
            </label>
            {scheduleNow && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleAddSessionRow}
                className="h-7 px-2.5 text-xs gap-1 bg-white border-primary-200 text-primary-700 hover:bg-primary-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Ajouter une séance
              </Button>
            )}
          </div>

          {scheduleNow && (
            <div className="space-y-3 pt-1">
              {plannedSessions.map((row, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-xl bg-white border border-slate-200 space-y-3 shadow-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-primary-500" />
                      Nouvelle séance #{idx + 1}
                    </span>
                    {plannedSessions.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveSessionRow(idx)}
                        className="text-rose-500 hover:text-rose-700 p-1 rounded hover:bg-rose-50 cursor-pointer"
                        title="Retirer cette séance"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                        Date
                      </label>
                      <input
                        type="date"
                        required={scheduleNow}
                        value={row.date}
                        onChange={(e) => handleUpdateSessionRow(idx, { date: e.target.value })}
                        className="w-full p-2 border border-slate-200 rounded-lg text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                        Heure
                      </label>
                      <input
                        type="time"
                        required={scheduleNow}
                        value={row.time}
                        onChange={(e) => handleUpdateSessionRow(idx, { time: e.target.value })}
                        className="w-full p-2 border border-slate-200 rounded-lg text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                        Praticien
                      </label>
                      <select
                        value={row.therapistId || ''}
                        onChange={(e) =>
                          handleUpdateSessionRow(idx, { therapistId: e.target.value })
                        }
                        className="w-full p-2 border border-slate-200 rounded-lg text-xs bg-white"
                      >
                        <option value="">Non assigné</option>
                        {therapists.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.prenom} {t.nom}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                        Statut
                      </label>
                      <select
                        value={row.statut || 'Confirmé'}
                        onChange={(e) =>
                          handleUpdateSessionRow(idx, {
                            statut: e.target.value as 'Confirmé' | 'Planifié',
                          })
                        }
                        className="w-full p-2 border border-slate-200 rounded-lg text-xs bg-white"
                      >
                        <option value="Confirmé">Confirmé</option>
                        <option value="Planifié">Planifié</option>
                      </select>
                    </div>
                  </div>

                  <DualMotifSelector
                    value={row.motif}
                    onChange={(val) => handleUpdateSessionRow(idx, { motif: val })}
                    availableMotifs={availableMotifs}
                    size="sm"
                    label="Acte(s) / Motif(s) de cette séance"
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="pt-3 flex justify-end gap-3 border-t border-slate-100">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={saving}
          >
            Annuler
          </Button>
          <Button type="submit" disabled={saving} className="gap-1.5">
            <Activity className="h-4 w-4" />
            {saving
              ? 'Enregistrement...'
              : scheduleNow
              ? `Créer la pathologie + ${plannedSessions.length} séance(s)`
              : 'Enregistrer la nouvelle pathologie'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
