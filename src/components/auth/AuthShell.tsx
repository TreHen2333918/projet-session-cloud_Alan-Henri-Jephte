/**
 * AuthShell.tsx - Mise en page commune aux écrans d'avant l'application (connexion, chargement,
 * erreur) : à gauche, le même panneau marine que la barre latérale de l'app, avec le logo, pour
 * que l'arrivée dans l'application se fasse sans changement de décor ; à droite, le contenu.
 */
import React from "react";
import logoUrl from "../../assets/logo.png";

export const AuthShell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="auth-screen">
    <aside className="auth-brand">
      <img src={logoUrl} alt="" width={56} height={56} className="auth-brand-logo" />
      <p className="auth-brand-name">Gestion des services communautaires</p>
      <p className="auth-brand-org">Cégep de Jonquière</p>
      <p className="auth-brand-lede">Activités, réservations de salles, facturation et rapprochement, au même endroit pour toute l'équipe.</p>
    </aside>
    <main className="auth-main">
      <div className="auth-panel">{children}</div>
    </main>
  </div>
);
