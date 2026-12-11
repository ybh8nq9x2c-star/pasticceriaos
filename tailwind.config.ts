import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";

/**
 * BakeryOs — Tailwind config.
 * I colori sono SEMANTICI e puntano alle CSS variables di globals.css:
 * il dark mode ([data-theme="dark"]) funziona senza `dark:` su ogni classe.
 * Vietati i valori arbitrari hex nelle pagine: usare i token qui sotto.
 */
const config: Config = {
  darkMode: ["selector", '[data-theme="dark"]'],
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Superfici
        bg:        "var(--color-bg)",
        surface:   { DEFAULT: "var(--color-surface)", 2: "var(--color-surface-2)", offset: "var(--color-surface-offset)" },
        border:    { DEFAULT: "var(--color-border)" },
        divider:   "var(--color-divider)",
        // Testo
        ink:       { DEFAULT: "var(--color-text)", muted: "var(--color-text-muted)", faint: "var(--color-text-faint)", inverse: "var(--color-text-inverse)" },
        // Azione/selezione (antracite), marchio (solo segni), focus + stati
        accent:    "var(--color-accent)",
        brand:     { mark: "var(--color-brand-mark)" },
        focus:     { DEFAULT: "var(--color-focus)", ring: "var(--color-focus-ring)" },
        todo:      "var(--color-todo)",
        primary:   { DEFAULT: "var(--color-primary)", hover: "var(--color-primary-hover)", light: "var(--color-primary-light)", fg: "var(--color-primary-fg)", ring: "var(--color-primary-ring)", soft: "var(--color-primary-soft)" },
        danger:    { DEFAULT: "var(--color-danger)", hover: "var(--color-danger-hover)", light: "var(--color-danger-light)", fg: "var(--color-danger-fg)", soft: "var(--color-danger-soft)" },
        warning:   { DEFAULT: "var(--color-warning)", strong: "var(--color-warning-strong)", light: "var(--color-warning-light)", fg: "var(--color-warning-fg)", soft: "var(--color-warning-soft)" },
        success:   { DEFAULT: "var(--color-success)", strong: "var(--color-success-strong)", light: "var(--color-success-light)", fg: "var(--color-success-fg)", soft: "var(--color-success-soft)" },
        info:      { DEFAULT: "var(--color-info)", strong: "var(--color-info-strong)", light: "var(--color-info-light)", fg: "var(--color-info-fg)" },
        neutral:   { light: "var(--color-neutral-light)" },
        glass:     "var(--color-bg-glass)",
      },
      borderColor: {
        DEFAULT: "var(--color-border)",
      },
      // Scala del redesign (docs/design/DESIGN_SYSTEM.md §2). Pesi reali del font: 400 e 700.
      // `micro` (12 px) SOLO per contatori nei pallini e tacche ridondanti dei grafici.
      // Testo in rem (16 px = 1rem): segue la dimensione del testo scelta nel browser. Stessi valori a 16 px.
      fontSize: {
        micro: ["0.75rem", { lineHeight: "1rem" }],
        xs:    ["0.875rem", { lineHeight: "1.25rem" }],
        sm:    ["0.9375rem", { lineHeight: "1.375rem" }],
        base:  ["1.0625rem", { lineHeight: "1.625rem" }],
        md:    ["1.0625rem", { lineHeight: "1.625rem" }],
        lg:    ["1.1875rem", { lineHeight: "1.75rem" }],
        xl:    ["1.3125rem", { lineHeight: "1.75rem", fontWeight: "700" }],
        "2xl": ["1.5rem", { lineHeight: "2rem", fontWeight: "700" }],
        "3xl": ["1.875rem", { lineHeight: "2.375rem", fontWeight: "700" }],
      },
      fontFamily: {
        sans: ["var(--font-sans, system-ui)", "system-ui", "sans-serif"],
        // `font-mono` marca i numeri: Atkinson con cifre tabulari (globals.css). Il monospazio
        // vero resta a code/kbd tramite --font-mono.
        mono: ["var(--font-sans, system-ui)", "system-ui", "sans-serif"],
      },
      borderRadius: {
        sm: "var(--radius-sm)",
        md: "var(--radius-md)",
        lg: "var(--radius-lg)",
        xl: "var(--radius-xl)",
        "2xl": "var(--radius-2xl)",
      },
      boxShadow: {
        sm: "var(--shadow-sm)",
        md: "var(--shadow-md)",
        lg: "var(--shadow-lg)",
      },
      transitionTimingFunction: {
        smooth: "cubic-bezier(0.16, 1, 0.3, 1)",
      },
      transitionDuration: {
        DEFAULT: "160ms",
      },
      maxWidth: {
        content: "1536px",
      },
    },
  },
  plugins: [
    // UX-11: `coarse:` = dispositivo touch (telefono/tablet in laboratorio).
    // Alza i target a 44/48px senza gonfiare la densità desktop.
    plugin(({ addVariant }) => {
      addVariant("coarse", "@media (pointer: coarse)");
      // Redesign D2: `fine:` = mouse/trackpad. Serve a stringere ciò che su touch resta ≥ 44 px.
      addVariant("fine", "@media (pointer: fine)");
      // Residuo 3: `bigtext:` = testo del browser molto più grande dello schermo (es. 200 % su telefono).
      // Nelle media query `em` è la dimensione del testo del browser: 19,5em = 312 px a 16 px (nessun telefono
      // reale), 390 px a 20, 468 a 24, 624 a 32. A 16 px su 320 px o più non scatta mai: l'aspetto non cambia.
      // Registrata dopo `coarse`/`fine`, quindi le sue regole vincono a parità di specificità.
      addVariant("bigtext", "@media (max-width: 19.5em)");
      // Solo per la barra in basso: cinque colonne uguali reggono le etichette («Produzione», «Magazzino», 14 px a
      // 16 px) fino a circa 22em di larghezza; sotto vanno a capo. 22.25em = 356 px a 16 px: telefoni da 360 e
      // 375 px invariati, da 320 px a capo anche a 16 px (colonne da 64 px, più strette di «Produzione»).
      addVariant("tabwrap", "@media (max-width: 22.25em)");
    }),
  ],
};

export default config;
