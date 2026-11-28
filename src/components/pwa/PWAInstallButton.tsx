import React, { useState } from 'react';
import { Download, Smartphone, Share, PlusSquare, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'banner' | 'full';
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'compact',
  className = '',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    if (variant === 'banner') {
      return (
        <div
          className={`bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-2xl p-4 shadow-sm flex items-center justify-between gap-3 ${className}`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Smartphone className="h-5 w-5 text-white" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold leading-tight">Installer l'application ReForme</p>
              <p className="text-[11px] text-emerald-50 mt-0.5 leading-snug">
                Accès direct depuis votre écran d'accueil et notifications push RDV / EVA.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={install}
            className="px-3.5 py-2 rounded-xl bg-white text-emerald-700 hover:bg-emerald-50 text-xs font-black shadow-xs shrink-0 flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            Installer
          </button>
        </div>
      );
    }

    if (variant === 'full') {
      return (
        <button
          type="button"
          onClick={install}
          className={`w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition-colors cursor-pointer ${className}`}
        >
          <Download className="h-4 w-4" />
          Installer l'application mobile
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={install}
        title="Installer l'application sur cet appareil"
        className={`inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-xs transition-colors cursor-pointer ${className}`}
      >
        <Download className="h-3.5 w-3.5" />
        <span>Installer</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        {variant === 'banner' ? (
          <div
            className={`bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-2xl p-4 shadow-sm flex items-center justify-between gap-3 ${className}`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                <Smartphone className="h-5 w-5 text-white" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-bold leading-tight">Installer sur iPhone / iPad</p>
                <p className="text-[11px] text-emerald-50 mt-0.5 leading-snug">
                  Ajoutez ReForme à votre écran d'accueil pour recevoir vos alertes.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowIOSGuide(true)}
              className="px-3.5 py-2 rounded-xl bg-white text-emerald-700 hover:bg-emerald-50 text-xs font-black shadow-xs shrink-0 transition-colors cursor-pointer"
            >
              Comment faire
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowIOSGuide(true)}
            className={`inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-3 py-1.5 text-xs font-bold text-emerald-800 transition-colors cursor-pointer ${className}`}
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span>Installer (iOS)</span>
          </button>
        )}

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-slate-100 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                    <Smartphone className="h-5 w-5" />
                  </div>
                  <h3 className="text-base font-bold text-slate-900">
                    Installer sur iPhone / iPad
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-1 text-slate-400 hover:text-slate-700 rounded-lg"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs text-slate-700 leading-relaxed">
                <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                  <Share className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
                  <p>
                    1. Appuyez sur le bouton <strong>Partager</strong> dans la barre de Safari (icône carrée avec flèche vers le haut).
                  </p>
                </div>
                <div className="flex items-start gap-2.5 p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                  <PlusSquare className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  <p>
                    2. Faites défiler et sélectionnez <strong>« Sur l'écran d'accueil »</strong>, puis confirmez <strong>Ajouter</strong>.
                  </p>
                </div>
                <p className="text-[11px] text-slate-500">
                  Ouvrez ensuite l'application depuis l'icône ReForme sur votre écran d'accueil et activez les notifications push.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full rounded-xl bg-slate-900 hover:bg-slate-800 py-2.5 text-xs font-bold text-white transition-colors"
              >
                J'ai compris
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
