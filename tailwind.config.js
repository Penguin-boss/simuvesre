/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        night: 'rgb(var(--ui-recess) / <alpha-value>)',
        surface: 'rgb(var(--ui-page) / <alpha-value>)',
        card: 'rgb(var(--ui-panel) / <alpha-value>)',
        accent: 'rgb(var(--ui-accent) / <alpha-value>)',
        violet: 'rgb(var(--ui-violet) / <alpha-value>)',
        success: 'rgb(var(--ui-success) / <alpha-value>)',
        ink: 'rgb(var(--ui-ink) / <alpha-value>)',
        muted: 'rgb(var(--ui-muted) / <alpha-value>)',
      },
      fontFamily: {
        display: ['"Space Grotesk Variable"', 'Space Grotesk', 'system-ui', 'sans-serif'],
        sans: ['"Inter Variable"', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 0 1px rgb(var(--ui-accent) / .25), 0 12px 40px -12px rgb(var(--ui-recess) / .7)',
        panel: '0 24px 60px -30px rgba(0,0,0,0.9)',
      },
      backgroundImage: {
        'grid-fine':
          'linear-gradient(to right, rgb(var(--ui-muted) / .07) 1px, transparent 1px), linear-gradient(to bottom, rgb(var(--ui-muted) / .07) 1px, transparent 1px)',
      },
      keyframes: {
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        'pulse-soft': {
          '0%, 100%': { opacity: '0.55' },
          '50%': { opacity: '1' },
        },
      },
      animation: {
        shimmer: 'shimmer 2.2s linear infinite',
        'pulse-soft': 'pulse-soft 2.4s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
