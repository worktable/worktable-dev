import Svg, { Path, Rect } from "react-native-svg"

// Lucide draws lines only. These are its icons for the places, filled in, which
// stay quiet at the size a tab bar has them.
const shapes = {
  Home: (
    <Path d="M3 10a2 2 0 0 1 .71-1.53l7-6a2 2 0 0 1 2.58 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2h-4.2v-6a1 1 0 0 0-1-1h-3.6a1 1 0 0 0-1 1v6H5a2 2 0 0 1-2-2z" />
  ),
  Inbox: (
    <>
      <Path d="M5.45 5.11A2 2 0 0 1 7.24 4h9.52a2 2 0 0 1 1.79 1.11L21.6 11.2H16a1 1 0 0 0-.86.5L13.9 13.8h-3.8L8.86 11.7a1 1 0 0 0-.86-.5H2.4z" />
      <Path d="M2 12.9h5.4l1.25 2.1a1 1 0 0 0 .86.5h4.98a1 1 0 0 0 .86-.5l1.25-2.1H22V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" />
    </>
  ),
  Threads: (
    <>
      <Path d="M16 10a2 2 0 0 1-2 2H6.83a2 2 0 0 0-1.42.59l-2.2 2.2A.71.71 0 0 1 2 14.29V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
      <Path d="M18 9h2a2 2 0 0 1 2 2v10.29a.71.71 0 0 1-1.21.5l-2.2-2.2A2 2 0 0 0 17.17 19H10a2 2 0 0 1-2-2v-3h6a4 4 0 0 0 4-4z" />
    </>
  ),
  Spaces: (
    <>
      <Rect x={3.5} y={9} width={17} height={12.5} rx={2.6} />
      <Rect x={5.5} y={5.4} width={13} height={1.9} rx={0.95} />
      <Rect x={7.5} y={2.2} width={9} height={1.9} rx={0.95} />
    </>
  ),
}

/** The icon of a place in Android's tab bar. */
export const TabIcon = ({
  name,
  color,
}: {
  name: keyof typeof shapes
  color: string
}) => (
  <Svg width={21} height={21} viewBox="0 0 24 24" fill={color}>
    {shapes[name]}
  </Svg>
)
