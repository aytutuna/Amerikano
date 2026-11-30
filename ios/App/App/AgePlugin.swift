import Capacitor
import DeclaredAgeRange

@objc(AgePlugin)
public class AgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AgePlugin"
    public let jsName = "Age"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "required", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ask", returnType: CAPPluginReturnPromise)
    ]

    // true where the system says the app has to ask (Texas, Utah, Louisiana and the like)
    @objc func required(_ call: CAPPluginCall) {
        guard #available(iOS 26.2, *) else {
            call.resolve(["required": false])
            return
        }
        Task {
            let on = (try? await AgeRangeService.shared.isEligibleForAgeFeatures) ?? false
            call.resolve(["required": on])
        }
    }

    // Gates at 13 and 18. South Korea's adult age is 19 and Apple wants gates two years apart; it is not a launch country.
    @objc func ask(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else {
            call.resolve(["range": NSNull(), "source": "apple"])
            return
        }
        DispatchQueue.main.async {
            guard let view = self.bridge?.viewController else {
                call.resolve(["range": NSNull(), "source": "apple"])
                return
            }
            Task {
                var range: Any = NSNull()
                if let answer = try? await AgeRangeService.shared.requestAgeRange(ageGates: 13, 18, in: view),
                   case .sharing(let r) = answer {
                    if let top = r.upperBound, top < 18 {
                        range = "minor"
                    } else if let low = r.lowerBound, low >= 18 {
                        range = "adult"
                    }
                }
                call.resolve(["range": range, "source": "apple"])
            }
        }
    }
}
