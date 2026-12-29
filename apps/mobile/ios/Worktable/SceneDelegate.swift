internal import Expo
import UIKit

@objc(SceneDelegate)
class SceneDelegate: ExpoAppSceneDelegate {
  // The launch screen's color stays until the app draws. A window has none, so it showed black.
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    let canvas = UIColor(named: "Canvas")
    window?.backgroundColor = canvas
    window?.rootViewController?.view.backgroundColor = canvas
  }
}
