import Foundation

/// Links that open the app: the email sign-in link and `DeliveryRequest.deepLink`.
///
/// Accepted shapes (custom scheme for dev and the Simulator, universal links in prod):
///   pagerless://auth/verify?token=…        https://<appHost>/auth/verify?token=…
///   pagerless://problems/prb_…             https://<appHost>/problems/prb_…
public enum DeepLink: Equatable, Sendable {
    case emailSignIn(token: String)
    case problem(id: String)

    public static let scheme = "pagerless"

    public static func parse(_ url: URL, appHosts: Set<String>) -> DeepLink? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased()
        else { return nil }

        var segments: [String]
        switch scheme {
        case Self.scheme:
            // pagerless://problems/x → host "problems", path "/x"
            segments = [components.host ?? ""] + components.path.split(separator: "/").map(String.init)
        case "https":
            guard let host = components.host?.lowercased(), appHosts.contains(host) else { return nil }
            segments = components.path.split(separator: "/").map(String.init)
        default:
            return nil
        }
        segments.removeAll { $0.isEmpty }

        switch segments {
        case ["auth", "verify"], ["auth"]:
            guard let token = components.queryItems?.first(where: { $0.name == "token" })?.value,
                  !token.isEmpty, token.count <= 512
            else { return nil }
            return .emailSignIn(token: token)
        case let s where s.count == 2 && s[0] == "problems":
            guard let id = NotificationRouter.validID(s[1], prefix: "prb") else { return nil }
            return .problem(id: id)
        default:
            return nil
        }
    }
}
