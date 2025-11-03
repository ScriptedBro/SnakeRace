/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './index.html',
    './game.js',
    './controller.js',
  ],
  theme: {
    extend: {
      colors: {
        board: '#0b1020',
        cell: '#111827',
        snake: '#10b981',
        apple: '#ef4444',
        power: '#3b82f6',
      },
      screens: {
        'xs': '380px',
      },
    },
  },
  plugins: [],
};

