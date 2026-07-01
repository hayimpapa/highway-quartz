/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        // Retro LCD palette — greenish-grey screen tones.
        lcd: {
          bg: '#8ba36b',
          bgdark: '#7c9460',
          ink: '#1f2a1c',
          shade: '#3a4a30',
          light: '#c3d49a',
        },
        panel: '#1f2a24',
      },
      fontFamily: {
        mono: ['"Courier New"', 'ui-monospace', 'monospace'],
      },
      keyframes: {
        'pop-in': {
          '0%': { transform: 'scale(0.6)', opacity: '0' },
          '60%': { transform: 'scale(1.1)', opacity: '1' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        blink: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.35' },
        },
      },
      animation: {
        'pop-in': 'pop-in 0.35s ease-out',
        blink: 'blink 1.1s ease-in-out infinite',
      },
    },
  },
  plugins: [],
}
