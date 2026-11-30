import Capacitor

class ViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(GoogleSignInPlugin())
        bridge?.registerPluginInstance(AgePlugin())
    }
}
