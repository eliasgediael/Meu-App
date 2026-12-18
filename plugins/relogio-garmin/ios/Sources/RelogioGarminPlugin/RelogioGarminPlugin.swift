import Foundation
import Capacitor
import ConnectIQ

/// Ponte com o app FORZA RUN do relógio Garmin (Connect IQ). O iPhone não fala direto com o relógio:
/// tudo passa pelo app Garmin Connect, que precisa estar instalado e pareado.
///
/// Fluxo:
/// 1. `escolher()` abre o Garmin Connect para a pessoa escolher o relógio; ele volta ao Forza Run pela URL
///    `forzarun-ciq://` com a lista de aparelhos (chega aqui pela notificação capacitorOpenURL).
/// 2. Os aparelhos ficam guardados (UserDefaults) e são reabertos a cada inicialização.
/// 3. `enviar({ mensagem })` manda a mensagem para o app FORZA RUN em cada relógio conectado.
/// 4. Mensagens do relógio chegam no evento "mensagem" ({ dados, relogio }).
@objc(RelogioGarminPlugin)
public class RelogioGarminPlugin: CAPPlugin, CAPBridgedPlugin, IQUIOverrideDelegate, IQDeviceEventDelegate, IQAppMessageDelegate {
    public let identifier = "RelogioGarminPlugin"
    public let jsName = "RelogioGarmin"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "estado", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "escolher", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "esquecer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "atualizar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enviar", returnType: CAPPluginReturnPromise)
    ]

    /// Id do app no manifest.xml do projeto Connect IQ (ad7a412961d14e91bcff3e12b826d604).
    private static let appUUID = UUID(uuidString: "ad7a4129-61d1-4e91-bcff-3e12b826d604")!
    /// App HYROX separado no relógio (hyrox-app/manifest.xml, e78ccd80c39642308611d9745066163c): só manda
    /// resultados de treino HYROX e recebe o "ack". Os treinos do plano continuam indo só para o app FORZA RUN.
    private static let hyroxUUID = UUID(uuidString: "e78ccd80-c396-4230-8611-d9745066163c")!
    /// Precisa ser igual ao CFBundleURLSchemes adicionado no Info.plist (workflow ios-build.yml).
    private static let urlScheme = "forzarun-ciq"
    private static let chaveAparelhos = "relogioGarmin.aparelhos"
    /// Diagnostic of the last return from Garmin Connect: { em (ms), qtd (devices in the URL) }.
    private static let chaveUltimaURL = "relogioGarmin.ultimaURL"

    private var aparelhos: [IQDevice] = []
    private var precisaGarminConnect = false
    /// Last forzarun-ciq:// URL already handled, so the one kept by Capacitor (lastURL) is read only once.
    private var urlTratada: String? = nil

    override public func load() {
        ConnectIQ.sharedInstance().initialize(withUrlScheme: Self.urlScheme, uiOverrideDelegate: self)
        aparelhos = carregarAparelhos()
        registrarTodos()
        NotificationCenter.default.addObserver(self, selector: #selector(abriuURL(_:)), name: .capacitorOpenURL, object: nil)
        // Cold start: the URL from Garmin Connect may have arrived before this observer existed.
        DispatchQueue.main.async { self.tratarURLGuardada() }
    }

    // MARK: - Métodos do JS

    @objc func estado(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.tratarURLGuardada()
            call.resolve(self.resumo())
        }
    }

    @objc func escolher(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.precisaGarminConnect = false
            ConnectIQ.sharedInstance().showDeviceSelection()
            call.resolve(["abriuGarminConnect": !self.precisaGarminConnect])
        }
    }

    @objc func esquecer(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            ConnectIQ.sharedInstance().unregister(forAllAppMessages: self)
            ConnectIQ.sharedInstance().unregister(forAllDeviceEvents: self)
            self.aparelhos = []
            self.salvarAparelhos()
            // The list Capacitor still keeps must not bring the forgotten watch back.
            self.urlTratada = (SceneDelegateProxy.shared.lastURL ?? ApplicationDelegateProxy.shared.lastURL)?.absoluteString
            call.resolve(self.resumo())
        }
    }

    /// "Atualizar" button: registers the watch apps' messages and device events again (the SDK can lose the
    /// registration when the watch reconnects or the app comes back from the background) and returns the state.
    @objc func atualizar(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // A device list that came back from Garmin Connect but was not read yet is read first.
            // Device events are NOT unregistered here: the SDK only tracks the status of registered devices,
            // so unregistering made a connected watch show as "fora de alcance" until the next BLE event.
            if !self.tratarURLGuardada() {
                ConnectIQ.sharedInstance().unregister(forAllAppMessages: self)
                for aparelho in self.aparelhos { self.registrarMensagens(aparelho) }
            }
            call.resolve(self.resumo())
        }
    }

    /// Envia `mensagem` (objeto JSON) para cada relógio conectado. Resolve com o resultado de cada um.
    @objc func enviar(_ call: CAPPluginCall) {
        guard let mensagem = call.options["mensagem"] as? [AnyHashable: Any] else {
            call.reject("mensagem ausente")
            return
        }
        // "app": "hyrox" manda para o app HYROX; sem ele (padrão), para o app FORZA RUN.
        let destino = (call.options["app"] as? String) == "hyrox" ? Self.hyroxUUID : Self.appUUID
        DispatchQueue.main.async {
            let alvos = self.aparelhos.filter { ConnectIQ.sharedInstance().getDeviceStatus($0) == .connected }
            if alvos.isEmpty {
                call.resolve(["enviados": 0, "resultados": [], "motivo": self.aparelhos.isEmpty ? "sem_relogio" : "desconectado"])
                return
            }
            var resultados: [[String: Any]] = []
            var enviados = 0
            let grupo = DispatchGroup()
            for aparelho in alvos {
                grupo.enter()
                let app = IQApp(uuid: destino, store: destino, device: aparelho)
                ConnectIQ.sharedInstance().sendMessage(mensagem, to: app, progress: nil) { resultado in
                    if resultado == .success { enviados += 1 }
                    resultados.append(["relogio": aparelho.friendlyName ?? "", "resultado": NSStringFromSendMessageResult(resultado) ?? ""])
                    grupo.leave()
                }
            }
            grupo.notify(queue: .main) {
                call.resolve(["enviados": enviados, "resultados": resultados])
            }
        }
    }

    // MARK: - Volta do Garmin Connect com a lista de relógios

    @objc private func abriuURL(_ notificacao: Notification) {
        guard let dados = notificacao.object as? [String: Any], let url = dados["url"] as? URL else { return }
        // Always handled: choosing the same watch again returns the same URL.
        DispatchQueue.main.async { self.tratarURL(url, repetida: true) }
    }

    /// Reads the URL Capacitor kept (SceneDelegateProxy / ApplicationDelegateProxy lastURL) when it is a
    /// device list from Garmin Connect not handled yet. Returns true when it handled one.
    @discardableResult
    private func tratarURLGuardada() -> Bool {
        let url = SceneDelegateProxy.shared.lastURL ?? ApplicationDelegateProxy.shared.lastURL
        guard let url = url, url.absoluteString != urlTratada else { return false }
        return tratarURL(url)
    }

    @discardableResult
    private func tratarURL(_ url: URL, repetida: Bool = false) -> Bool {
        guard url.scheme?.lowercased() == Self.urlScheme, repetida || url.absoluteString != urlTratada else { return false }
        urlTratada = url.absoluteString
        let lista = (ConnectIQ.sharedInstance().parseDeviceSelectionResponse(from: url) as? [IQDevice]) ?? []
        UserDefaults.standard.set(["em": Date().timeIntervalSince1970 * 1000, "qtd": lista.count], forKey: Self.chaveUltimaURL)
        if !lista.isEmpty {
            ConnectIQ.sharedInstance().unregister(forAllAppMessages: self)
            ConnectIQ.sharedInstance().unregister(forAllDeviceEvents: self)
            aparelhos = lista
            salvarAparelhos()
            registrarTodos()
        }
        notifyListeners("relogios", data: resumo(), retainUntilConsumed: true)
        return true
    }

    // MARK: - Delegates do Connect IQ

    public func needsToInstallConnectMobile() {
        precisaGarminConnect = true
        notifyListeners("relogios", data: resumo(), retainUntilConsumed: true)
    }

    public func deviceStatusChanged(_ device: IQDevice!, status: IQDeviceStatus) {
        notifyListeners("relogios", data: resumo())
        // Ao conectar, a mensagem do relógio é registrada de novo (o SDK pede registro com o aparelho ativo).
        if status == .connected { registrarMensagens(device) }
    }

    public func receivedMessage(_ message: Any!, from app: IQApp!) {
        var dados: JSObject = ["relogio": app?.device?.friendlyName ?? "",
                               "app": app?.uuid == Self.hyroxUUID ? "hyrox" : "forza"]
        if let dic = message as? [String: Any] {
            dados["dados"] = JSTypes.coerceDictionaryToJSObject(dic as NSDictionary) ?? [:]
        } else {
            return
        }
        // retainUntilConsumed: se o JS ainda não registrou o ouvinte (app abrindo), a mensagem espera.
        notifyListeners("mensagem", data: dados, retainUntilConsumed: true)
    }

    // MARK: - Aparelhos

    private func registrarTodos() {
        for aparelho in aparelhos {
            ConnectIQ.sharedInstance().register(forDeviceEvents: aparelho, delegate: self)
            registrarMensagens(aparelho)
        }
    }

    private func registrarMensagens(_ aparelho: IQDevice) {
        for id in [Self.appUUID, Self.hyroxUUID] {
            let app = IQApp(uuid: id, store: id, device: aparelho)
            ConnectIQ.sharedInstance().register(forAppMessages: app, delegate: self)
        }
    }

    private func resumo() -> JSObject {
        let lista: [JSObject] = aparelhos.map { a in
            ["id": a.uuid.uuidString, "nome": a.friendlyName ?? "", "modelo": a.modelName ?? "",
             "status": Self.textoStatus(ConnectIQ.sharedInstance().getDeviceStatus(a))]
        }
        var r: JSObject = ["relogios": lista, "precisaGarminConnect": precisaGarminConnect]
        if let u = UserDefaults.standard.dictionary(forKey: Self.chaveUltimaURL),
           let em = u["em"] as? Double, let qtd = u["qtd"] as? Int {
            r["ultimaURL"] = ["em": em, "qtd": qtd]
        }
        return r
    }

    private static func textoStatus(_ s: IQDeviceStatus) -> String {
        switch s {
        case .connected: return "conectado"
        case .notConnected: return "desconectado"
        case .bluetoothNotReady: return "bluetooth_desligado"
        case .notFound: return "nao_encontrado"
        default: return "invalido"
        }
    }

    private func salvarAparelhos() {
        let dados = try? NSKeyedArchiver.archivedData(withRootObject: aparelhos, requiringSecureCoding: true)
        UserDefaults.standard.set(dados, forKey: Self.chaveAparelhos)
    }

    private func carregarAparelhos() -> [IQDevice] {
        guard let dados = UserDefaults.standard.data(forKey: Self.chaveAparelhos) else { return [] }
        let lista = try? NSKeyedUnarchiver.unarchivedObject(ofClasses: [NSArray.self, IQDevice.self], from: dados)
        return (lista as? [IQDevice]) ?? []
    }
}
