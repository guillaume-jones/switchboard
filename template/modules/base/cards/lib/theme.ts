import { useSyncExternalStore } from 'react'

/** A phone-sized touch screen. `Root` mirrors it as the `data-mobile` attribute on `<html>`. */
export const MOBILE_QUERY = '(max-width: 700px) and (pointer: coarse), (max-height: 500px) and (pointer: coarse)'

const mobileQuery = matchMedia(MOBILE_QUERY)

const subscribeMobile = (listener: () => void) => {
  mobileQuery.addEventListener('change', listener)
  return () => mobileQuery.removeEventListener('change', listener)
}
const isMobile = () => mobileQuery.matches

export const useMobile = () => useSyncExternalStore(subscribeMobile, isMobile)
