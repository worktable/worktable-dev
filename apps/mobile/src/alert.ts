import { Alert as Native, type AlertButton } from "react-native"

/** A dialog that Back or a tap beside it closes, as Android's own do. */
export const Alert = {
  alert: (title: string, message?: string, buttons?: AlertButton[]) =>
    Native.alert(title, message, buttons, { cancelable: true }),
}
