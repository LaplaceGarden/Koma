import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Self-hosted cross-platform variable fonts (guarantees identical typography on Windows & macOS offline)
import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/fira-code'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
import App from './App'
import './styles/theme.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
