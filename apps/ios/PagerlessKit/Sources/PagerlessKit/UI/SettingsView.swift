#if os(iOS)
import SwiftUI

public struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @State private var people: [Person] = []
    @State private var peopleError: String?
    @State private var testing = false
    @State private var testResult: String?
    @State private var testFailed = false
    @State private var passkeyBusy = false
    @State private var passkeyMessage: String?

    public init() {}

    public var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(people) { p in
                        HStack(spacing: 12) {
                            Text(String(p.name.prefix(1)).uppercased())
                                .font(.subheadline.weight(.semibold))
                                .frame(width: 32, height: 32)
                                .background(Pager.lcd, in: Circle())
                                .foregroundStyle(Pager.lcdInk)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.id == model.session?.personId ? "\(p.name) (you)" : p.name)
                                    .foregroundStyle(Pager.ink)
                                Text(stepLabel(p.order)).font(.footnote).foregroundStyle(Pager.ink2)
                            }
                        }
                    }
                    .onMove(perform: move)
                    if let peopleError { ErrorLine(peopleError) }
                } header: {
                    Text("Who to wake")
                } footer: {
                    Text("Pagerless wakes the first person. If nobody answers, it wakes the next one. Drag to change the order.")
                }

                Section {
                    if let permission = model.permission {
                        Label(permission.summary, systemImage: permission.allowed ? "bell.badge" : "bell.slash")
                            .foregroundStyle(permission.allowed ? Pager.ink : Pager.hotInk)
                        if !permission.allowed || !permission.timeSensitive {
                            Button("Open iPhone Settings") {
                                if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                            }
                        }
                    }
                    Button {
                        Task { await test() }
                    } label: {
                        HStack {
                            Text("Test my phone")
                            Spacer()
                            if testing { ProgressView() }
                        }
                    }
                    .disabled(testing)
                    if let testResult {
                        if testFailed { ErrorLine(testResult) } else { Text(testResult).foregroundStyle(Pager.ok) }
                    }
                } header: {
                    Text("This phone")
                }

                Section {
                    if model.passkeyRegistered {
                        Label("Face ID approvals are on for this phone.", systemImage: "faceid")
                            .foregroundStyle(Pager.ok)
                    } else {
                        Button {
                            Task { await turnOnPasskey() }
                        } label: {
                            Label("Turn on Face ID approvals", systemImage: "faceid")
                        }
                        .disabled(passkeyBusy)
                    }
                    if let passkeyMessage { Text(passkeyMessage).font(.footnote).foregroundStyle(Pager.ink2) }
                } header: {
                    Text("Approvals")
                } footer: {
                    Text("Risky fixes need your face or fingerprint, so a lost phone can't approve them.")
                }

                Section {
                    Button("Sign out", role: .destructive) { Task { await model.signOut() } }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Pager.paper.ignoresSafeArea())
            .navigationTitle("Settings")
            .toolbar { EditButton() }
            .task {
                await model.refreshPermission()
                await loadPeople()
            }
            .refreshable { await loadPeople() }
        }
        .tint(Pager.ink)
    }

    private func stepLabel(_ order: Int) -> String {
        if order == 0 { return "First" }
        let minutes = Timing.escalateStepS * order / 60
        return "Then, after \(minutes) min with no answer"
    }

    private func loadPeople() async {
        do {
            people = try await model.api.people().sorted { $0.order < $1.order }
            peopleError = nil
        } catch {
            peopleError = error.plainMessage
        }
    }

    /// Reorder locally, then save only the people whose place changed. On failure, reload the
    /// server's order so the screen never shows an order that isn't real.
    private func move(from source: IndexSet, to destination: Int) {
        var reordered = people
        reordered.move(fromOffsets: source, toOffset: destination)
        let changed = reordered.enumerated().compactMap { i, p -> Person? in
            guard p.order != i else { return nil }
            var copy = p
            copy.order = min(i, 10)
            return copy
        }
        people = reordered.enumerated().map { i, p in
            var copy = p
            copy.order = min(i, 10)
            return copy
        }
        Task {
            do {
                for p in changed { _ = try await model.api.updatePerson(p) }
                peopleError = nil
            } catch {
                let message = (error as? APIError)?.plainMessage ?? "Try again."
                peopleError = "Couldn't save the new order. \(message)"
                await loadPeople()
            }
        }
    }

    private func test() async {
        testing = true
        defer { testing = false }
        guard let r = await model.testMyPhone() else {
            testFailed = true
            testResult = model.banner ?? "Couldn't send a test."
            return
        }
        testFailed = !r.ok
        testResult = r.ok
            ? "Sent. Your phone should buzz in a few seconds."
            : "The test didn't reach this phone. Check that notifications are on, then try again."
    }

    private func turnOnPasskey() async {
        passkeyBusy = true
        defer { passkeyBusy = false }
        do {
            try await model.registerPasskey()
            passkeyMessage = nil
        } catch let e as PasskeyError {
            passkeyMessage = e == .cancelled ? nil : e.plainMessage
        } catch let e as APIError {
            passkeyMessage = e.plainMessage
        } catch {
            passkeyMessage = "Couldn't turn on Face ID. Try again."
        }
    }
}
#endif
