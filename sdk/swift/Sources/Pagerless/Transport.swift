import Foundation

/// What the server answered.
public struct PagerlessResponse {
    public var status: Int
    /// The `Retry-After` header, as sent (seconds or an HTTP date).
    public var retryAfter: String?

    public init(status: Int, retryAfter: String? = nil) {
        self.status = status
        self.retryAfter = retryAfter
    }
}

/// Sends one request. Replace it to route events through your own networking, or in tests.
/// `completion` may be called on any thread, exactly once.
public protocol PagerlessTransport {
    func post(
        url: URL, headers: [String: String], body: Data,
        completion: @escaping (Result<PagerlessResponse, Error>) -> Void
    )
}

/// The default transport: an ephemeral URLSession (no cookies, no cache).
final class URLSessionTransport: PagerlessTransport {
    private let session: URLSession

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.httpCookieStorage = nil
        config.urlCache = nil
        session = URLSession(configuration: config)
    }

    func post(
        url: URL, headers: [String: String], body: Data,
        completion: @escaping (Result<PagerlessResponse, Error>) -> Void
    ) {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
        request.httpBody = body
        session.dataTask(with: request) { _, response, error in
            if let error = error {
                completion(.failure(error))
                return
            }
            guard let http = response as? HTTPURLResponse else {
                completion(.failure(URLError(.badServerResponse)))
                return
            }
            completion(.success(PagerlessResponse(
                status: http.statusCode, retryAfter: http.value(forHTTPHeaderField: "Retry-After")
            )))
        }.resume()
    }
}

/// What to do with a batch after a send.
enum SendOutcome: Equatable {
    /// Delivered: drop it from the queue.
    case delivered
    /// The key was refused: turn off for this launch and clear the queue.
    case keyRefused
    /// Keep it and try again after `seconds`.
    case retry(after: TimeInterval)
    /// The server will never take it: drop it and count it.
    case drop
}

enum Backoff {
    static let maxWait: TimeInterval = 300

    /// Full-jitter exponential backoff: max(0.5 s, rand × min(300 s, 1 s × 2^(failures-1))).
    static func delay(failures: Int, random: Double) -> TimeInterval {
        let exp = pow(2.0, Double(max(0, min(failures - 1, 30))))
        return max(0.5, random * min(maxWait, exp))
    }

    /// `Retry-After` as seconds or an HTTP date, capped at 5 minutes; nil when absent or unreadable.
    static func retryAfter(_ header: String?, now: Date) -> TimeInterval? {
        guard let raw = header?.trimmingCharacters(in: .whitespaces), !raw.isEmpty else { return nil }
        if let seconds = Double(raw) { return min(maxWait, max(0, seconds)) }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        guard let date = f.date(from: raw) else { return nil }
        return min(maxWait, max(0, date.timeIntervalSince(now)))
    }

    static func outcome(_ result: Result<PagerlessResponse, Error>, failures: Int, random: Double, now: Date) -> SendOutcome {
        switch result {
        case .failure:
            return .retry(after: delay(failures: failures, random: random))
        case .success(let r):
            switch r.status {
            case 200..<300: return .delivered
            case 401, 403: return .keyRefused
            case 429, 503:
                return .retry(after: retryAfter(r.retryAfter, now: now) ?? delay(failures: failures, random: random))
            case 408, 500..<600: return .retry(after: delay(failures: failures, random: random))
            default: return .drop
            }
        }
    }
}
