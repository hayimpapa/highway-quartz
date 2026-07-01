import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import HighwayHitchhiker from './HighwayHitchhiker.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <HighwayHitchhiker />
  </StrictMode>,
)
