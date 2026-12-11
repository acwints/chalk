import Foundation
import XCTest
@testable import Arrowclip

final class HostedShareTests: XCTestCase {
    private let objectURL = URL(string: "https://storage.example.test/video?partNumber=2")!

    func testResumeSendsOnlyMissingByteRanges() throws {
        let plan = UploadPlan(complete: false, partSize: 8, parts: [
            .init(number: 2, url: objectURL),
            .init(number: 3, url: objectURL),
        ])

        let chunks = try plan.missingParts(byteCount: 19, origin: HostedShareAPI.origin)

        XCTAssertEqual(chunks.map(\.offset), [8, 16])
        XCTAssertEqual(chunks.map(\.count), [8, 3])
    }

    func testRejectsDuplicateAndOutOfBoundsParts() {
        for numbers in [[2, 2], [0], [3], [Int.max]] {
            let plan = UploadPlan(complete: false, partSize: 8, parts: numbers.map {
                .init(number: $0, url: objectURL)
            })
            XCTAssertThrowsError(try plan.missingParts(byteCount: 16, origin: HostedShareAPI.origin))
        }
    }

    func testProductionRejectsInsecureStorageURL() {
        let url = URL(string: "http://storage.example.test/video")!
        let plan = UploadPlan(complete: false, partSize: 8, parts: [.init(number: 1, url: url)])

        XCTAssertThrowsError(try plan.missingParts(byteCount: 16, origin: HostedShareAPI.origin))
    }

    func testBrowserSignInOpensOnlyTheMatchingArrowclipConnection() throws {
        let origin = HostedShareAPI.origin
        let matchingURL = origin.appendingPathComponent("app/").absoluteString + "?user_code=ABCD-1234"
        for (url, valid) in [
            (matchingURL, true),
            ("https://other.example/app/?user_code=ABCD-1234", false),
            ("https://arrowclip.com/app/?user_code=ABCD-1234&returnTo=https://other.example", false),
            ("https://arrowclip.com/app/?user_code=OTHER", false),
        ] {
            let data = try JSONSerialization.data(withJSONObject: [
                "device_code": "secret", "user_code": "ABCD-1234", "verification_uri_complete": url,
                "expires_in": 600, "interval": 5,
            ])
            let signIn = try JSONDecoder().decode(HostedBrowserSignIn.self, from: data)
            XCTAssertEqual((try? signIn.browserURL(for: origin))?.absoluteString, valid ? matchingURL : nil)
        }
    }
}
