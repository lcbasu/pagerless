#if canImport(SwiftUI) && canImport(Combine)
import SwiftUI

@available(iOS 13.0, macOS 10.15, tvOS 13.0, watchOS 6.0, *)
extension View {
    /// Records `name` as the current screen each time this view appears.
    ///
    ///     CartView().pagerlessScreen("Cart")
    public func pagerlessScreen(_ name: String) -> some View {
        onAppear { Pagerless.screen(name) }
    }
}
#endif
