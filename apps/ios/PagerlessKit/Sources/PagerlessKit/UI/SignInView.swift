#if os(iOS)
import SwiftUI

public struct SignInView: View {
    @Environment(AppModel.self) private var model
    @State private var email = ""
    @State private var sentTo: String?
    @State private var busy = false
    @State private var error: String?

    public init() {}

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                LCDPanel(lines: LCD.screen(["PAGERLESS", sentTo == nil ? "SIGN IN" : "CHECK YOUR EMAIL"]))
                    .padding(.top, 40)

                if let sentTo {
                    Text("We sent a link to \(sentTo). Open it on this phone to sign in.")
                        .foregroundStyle(Pager.ink2)
                    Button("Use a different email") { self.sentTo = nil }
                        .buttonStyle(PagerButtonStyle(.alt))
                } else {
                    Text("Your apps, watched. You only get woken when it matters.")
                        .font(.title3)
                        .foregroundStyle(Pager.ink2)

                    Button {
                        Task { await passkey() }
                    } label: {
                        Label("Log in with Face ID", systemImage: "faceid")
                    }
                    .buttonStyle(PagerButtonStyle(.primary))
                    .disabled(busy)

                    Text("or").font(.footnote).foregroundStyle(Pager.ink3).frame(maxWidth: .infinity)

                    TextField("you@example.com", text: $email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.send)
                        .onSubmit { Task { await sendLink() } }
                        .padding(12)
                        .background(Pager.card, in: RoundedRectangle(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Pager.ink.opacity(0.22), lineWidth: 1))
                        .accessibilityLabel("Email")

                    Button("Email me a link") { Task { await sendLink() } }
                        .buttonStyle(PagerButtonStyle(.alt))
                        .disabled(busy || !email.contains("@"))
                }

                if let error { ErrorLine(error) }
                if busy { ProgressView().frame(maxWidth: .infinity) }
            }
            .padding(20)
        }
        .background(Pager.paper.ignoresSafeArea())
    }

    private func sendLink() async {
        guard email.contains("@") else { return }
        busy = true
        defer { busy = false }
        do {
            try await model.startEmailLink(email: email)
            error = nil
            sentTo = email
        } catch {
            self.error = error.plainMessage
        }
    }

    private func passkey() async {
        busy = true
        defer { busy = false }
        do {
            try await model.signInWithPasskey()
            error = nil
        } catch let e as PasskeyError {
            error = e == .cancelled ? nil : (e == .noPasskey
                ? "No Face ID login on this phone yet. Use the email link once, then turn on Face ID."
                : e.plainMessage)
        } catch let e as APIError {
            error = e.plainMessage
        } catch {
            self.error = "Couldn't sign you in. Try the email link."
        }
    }
}
#endif
