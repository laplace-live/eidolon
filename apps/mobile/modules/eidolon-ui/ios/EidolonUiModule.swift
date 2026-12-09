import ExpoModulesCore
import UIKit

public final class EidolonUiModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EidolonUi")

    // iOS 26 softens a scroll view's edge where a bar lies over it, but knows only its own bars.
    // A bar of the app's own (the chat's message box) joins in through this interaction, which
    // makes the glass and text inside the container shape the blur at that edge.
    AsyncFunction("attachScrollEdgeElements") { (containerTag: Int, scrollViewTag: Int, edge: String) in
      #if compiler(>=6.2) // Xcode 26
      if #available(iOS 26.0, *) {
        guard
          let container = self.appContext?.findView(withTag: containerTag, ofType: UIView.self),
          let host = self.appContext?.findView(withTag: scrollViewTag, ofType: UIView.self),
          let scrollView = Self.scrollView(in: host)
        else {
          return
        }
        let rectEdge: UIRectEdge = edge == "top" ? .top : .bottom
        if let interaction = container.interactions.lazy
          .compactMap({ $0 as? UIScrollEdgeElementContainerInteraction }).first
        {
          interaction.scrollView = scrollView
          interaction.edge = rectEdge
        } else {
          // Set before it is added, as UIKit's own example does.
          let interaction = UIScrollEdgeElementContainerInteraction()
          interaction.scrollView = scrollView
          interaction.edge = rectEdge
          container.addInteraction(interaction)
        }
      }
      #endif
    }
    .runOnQueue(.main)
  }

  /// React Native's scroll view component is a plain view holding the scroll view.
  private static func scrollView(in view: UIView) -> UIScrollView? {
    if let scrollView = view as? UIScrollView {
      return scrollView
    }
    for subview in view.subviews {
      if let found = scrollView(in: subview) {
        return found
      }
    }
    return nil
  }
}
