import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles/global.css'
import { installKeyRepeatGuard } from './utils/keyRepeat'
import { installPadBridge } from './utils/padBridge'

installKeyRepeatGuard(window)
// any controller, through Vault Pad (falls back to Chromium's own list without it)
installPadBridge(window.api?.pad)

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
