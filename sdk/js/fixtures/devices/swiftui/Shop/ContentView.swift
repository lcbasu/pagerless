import SwiftUI

struct ContentView: View {
    @EnvironmentObject var cart: Cart

    var body: some View {
        Text("Items: \(cart.items.count)")
    }
}

final class Cart: ObservableObject {
    @Published var items: [String] = []
}
