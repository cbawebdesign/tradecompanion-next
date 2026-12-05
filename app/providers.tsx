"use client"

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState, useEffect } from 'react'
import { useSignalR } from '@/hooks/useSignalR'
import { useTweetsPolling } from '@/hooks/useTweetsPolling'
import { useFilingsPolling } from '@/hooks/useFilingsPolling'
import { usePrevCloses } from '@/hooks/usePrevCloses'
import { useQuoteSnapshot } from '@/hooks/useQuoteSnapshot'
import { usePriceAlerts } from '@/hooks/usePriceAlerts'
import { useCrossWindowSync } from '@/hooks/useCrossWindowSync'
import { useQuoteBroadcaster } from '@/hooks/useQuoteBroadcast'
import { useTradeExchangePolling } from '@/hooks/useTradeExchangePolling'
import { useCatalystPolling } from '@/hooks/useCatalystPolling'
import { useNewsHub } from '@/hooks/useNewsHub'
import { useAudioRules } from '@/hooks/useAudioRules'
import { useStockDataPreload } from '@/hooks/useStockDataPreload'
import { useAlertAuditor } from '@/hooks/useAlertAuditor'
import { useAirtablePolling } from '@/hooks/useAirtablePolling'
import { useLoginBackfill } from '@/hooks/useLoginBackfill'
import { useCosmosSync } from '@/hooks/useCosmosSync'
import { useAzureKeepAlive } from '@/hooks/useAzureKeepAlive'
import { useRemotePrBlacklist } from '@/hooks/useRemotePrBlacklist'
import { useRemoteSymbolBlocklist } from '@/hooks/useRemoteSymbolBlocklist'
import { useStore } from '@/store/useStore'
import { LoginGate } from '@/components/LoginGate'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { isPopoutWindow } from '@/lib/popout'

// Apply theme on mount and when it changes
function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useStore((s) => s.config.theme)

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme || 'blue')
  }, [theme])

  return <>{children}</>
}

// Friendly "are you sure?" on tab close. Browsers lock down the text of the
// native beforeunload dialog (can't customize for security), so the actual
// prompt wording is the generic "Leave site?" — but it blocks accidental
// closes, which is what Justin asked for.
function CloseConfirmation() {
  useEffect(() => {
    // Only the main window. Closing a pop-out loses nothing, and the prompt
    // there just got in the way.
    if (isPopoutWindow()) return
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = 'Heading out? Everything is saved — see you next time.'
      return e.returnValue
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])
  return null
}

// Startup-window timer. isBootstrapping defaults to true on every fresh
// load (it's not persisted) and we flip it false after ~8 seconds — long
// enough for SignalR backfill + initial Airtable / TX / catalyst polls to
// land. The AlertBar reads this flag and shows a quiet "Loading alerts…"
// placeholder instead of letting users watch the million-row scroll fly
// past on startup.
function BootstrapWindow() {
  const setBootstrapping = useStore((s) => s.setBootstrapping)
  useEffect(() => {
    const t = setTimeout(() => setBootstrapping(false), 8000)
    return () => clearTimeout(t)
  }, [setBootstrapping])
  return null
}

// Split hooks into isolated components so re-renders don't cascade.
// Previously all 13 hooks were in one component — when usePriceAlerts or
// useQuoteBroadcast triggered (every 250ms from quotes), ALL hooks re-ran.

function RealTimeConnection() {
  useSignalR()
  useNewsHub()
  // Audio rules sit beside the alert streams they apply to.
  useAudioRules()
  return null
}

function QuoteProcessor() {
  // These subscribe to quotes (high-frequency) — isolated from other hooks
  usePriceAlerts()
  useQuoteBroadcaster()
  return null
}

function AlertPolling() {
  // REST polling hooks — fire on their own intervals, don't need quote updates
  useTweetsPolling()
  useFilingsPolling()
  useTradeExchangePolling()
  useCatalystPolling()
  useAlertAuditor()
  useAirtablePolling()
  useLoginBackfill()
  return null
}

function DataSync() {
  // Background data sync — infrequent updates
  usePrevCloses()
  // Current prices for watchlist / flagged rows, so a thin name is not blank
  // until it happens to print. Main window only — pop-outs get quotes relayed
  // from here via useQuoteReceiver.
  useQuoteSnapshot()
  useStockDataPreload()
  useCrossWindowSync()
  useCosmosSync()
  useRemotePrBlacklist()
  useRemoteSymbolBlocklist()
  useAzureKeepAlive()
  return null
}

function SignalRProvider({ children }: { children: React.ReactNode }) {
  return (
    <>
      <RealTimeConnection />
      <QuoteProcessor />
      <AlertPolling />
      <DataSync />
      {children}
    </>
  )
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 1000 * 60, // 1 minute
        refetchOnWindowFocus: false,
      },
    },
  }))

  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
  }, [])

  // Prevent hydration mismatch
  if (!mounted) {
    return null
  }

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <LoginGate>
            <CloseConfirmation />
            <BootstrapWindow />
            <SignalRProvider>
              {children}
            </SignalRProvider>
          </LoginGate>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  )
}
