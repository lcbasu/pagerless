#if os(iOS)
import SwiftUI

/// Signed out: sign in. Signed in: Problems and Settings.
public struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase

    public init() {}

    public var body: some View {
        @Bindable var model = model
        Group {
            if model.isSignedIn {
                TabView(selection: $model.selectedTab) {
                    ProblemsListView()
                        .tabItem { Label("Problems", systemImage: "exclamationmark.bubble") }
                        .tag(AppModel.Tab.problems)
                    SettingsView()
                        .tabItem { Label("Settings", systemImage: "gearshape") }
                        .tag(AppModel.Tab.settings)
                }
                .tint(Pager.ink)
                .task { await model.refresh() }
            } else {
                SignInView()
            }
        }
        .overlay(alignment: .top) {
            if let banner = model.banner {
                ErrorLine(banner)
                    .padding(.horizontal, 16)
                    .onTapGesture { model.banner = nil }
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .task(id: banner) {
                        try? await Task.sleep(for: .seconds(6))
                        if model.banner == banner { model.banner = nil }
                    }
            }
        }
        .animation(.default, value: model.banner)
        .onOpenURL { url in Task { await model.open(url: url) } }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.refresh() } }
        }
    }
}
#endif
