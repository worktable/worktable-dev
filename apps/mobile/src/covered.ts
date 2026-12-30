import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type RefObject,
} from "react"

/**
 * React Native also tells what opened a Modal of the touches in it. What moves
 * with a finger counts what is open over it, and stays still meanwhile.
 */
export const Covered = createContext<RefObject<number> | undefined>(undefined)

/** How many things are open over this. Provide it to what is inside. */
export const useCovers = () => useRef(0)

/** For what opens over the rest. */
export function useCover() {
  const under = useContext(Covered)
  useEffect(() => {
    if (!under) return
    under.current++
    return () => {
      under.current--
    }
  }, [under])
}
