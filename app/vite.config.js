import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // Set by the GitHub Pages workflow ('/bdsu/'); local dev/build serve from '/'
  base: process.env.BASE_PATH || '/',
})
