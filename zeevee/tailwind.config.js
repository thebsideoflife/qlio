/** @type {import('tailwindcss').Config} */
export default {
    darkMode: ["class"],
    content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
  	extend: {
  		colors: {
  			border: 'hsl(var(--border))',
  			input: 'hsl(var(--input))',
  			ring: 'hsl(var(--ring))',
  			background: 'hsl(var(--background))',
  			foreground: 'hsl(var(--foreground))',
  			primary: {
  				DEFAULT: 'hsl(var(--primary))',
  				foreground: 'hsl(var(--primary-foreground))'
  			},
  			secondary: {
  				DEFAULT: 'hsl(var(--secondary))',
  				foreground: 'hsl(var(--secondary-foreground))'
  			},
  			destructive: {
  				DEFAULT: 'hsl(var(--destructive))',
  				foreground: 'hsl(var(--destructive-foreground))'
  			},
  			muted: {
  				DEFAULT: 'hsl(var(--muted))',
  				foreground: 'hsl(var(--muted-foreground))'
  			},
  			accent: {
  				DEFAULT: 'hsl(var(--accent))',
  				foreground: 'hsl(var(--accent-foreground))'
  			},
  			popover: {
  				DEFAULT: 'hsl(var(--popover))',
  				foreground: 'hsl(var(--popover-foreground))'
  			},
  			card: {
  				DEFAULT: 'hsl(var(--card))',
  				foreground: 'hsl(var(--card-foreground))'
  			},
  			// Qlio orange (logo #FF6A33 = 500): timeline, playhead, selections, links
  			brand: {
  				50: '#FFF4EE',
  				100: '#FFE4D6',
  				200: '#FFC8AE',
  				300: '#FFA47F',
  				400: '#FF8559',
  				500: '#FF6A33',
  				600: '#E5501A',
  				700: '#B93E12',
  				800: '#923314',
  				900: '#762C14',
  				950: '#401407'
  			},
  			// The gold of the logo's screen: the timeline's colour
  			gold: {
  				DEFAULT: 'hsl(var(--gold))',
  				200: '#F6DDB0',
  				300: '#F1C47C',
  				400: '#ECBC6C',
  				500: '#D9A458',
  				600: '#BC8640',
  				700: '#9C6B2E',
  				800: '#6E4A20'
  			}
  		},
  		borderRadius: {
  			lg: 'var(--radius)',
  			md: 'calc(var(--radius) - 2px)',
  			sm: 'calc(var(--radius) - 4px)'
  		}
  	}
  },
  plugins: [require("tailwindcss-animate")],
}

