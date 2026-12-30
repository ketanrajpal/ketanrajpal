#if os(iOS) || os(macOS)
import SwiftUI
import AuthenticationServices
import Security
import CryptoKit
import SQLite3

#if os(macOS)
private let cacheProtection:Data.WritingOptions = .atomic
#else
private let cacheProtection:Data.WritingOptions = .completeFileProtection
#endif
private struct SignInFailure: Error { let status: Int }
private enum Problem: Error { case access, configuration, library }
private let session = URLSession(configuration: .ephemeral)
private func json(_ data: Data) throws -> [String:Any] {
    guard let object = try JSONSerialization.jsonObject(with:data) as? [String:Any] else { throw Problem.configuration }
    return object
}
private func random() throws -> String {
    var bytes = [UInt8](repeating:0,count:32)
    guard SecRandomCopyBytes(kSecRandomDefault,32,&bytes) == errSecSuccess else { throw Problem.configuration }
    return bytes.map { String(format:"%02x",$0) }.joined()
}
private enum Keychain {
    static let key: [String:Any] = [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"dev.ketanrajpal.personal",kSecAttrAccount as String:"appleSession"]
    static func read() -> String? {
        var q = key
        q[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary,&value) == errSecSuccess, let data = value as? Data else {return nil}
        return String(data:data,encoding:.utf8)
    }
    static func save(_ token:String) throws {
        var q = key
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        try clear()
        guard SecItemAdd(q as CFDictionary,nil) == errSecSuccess else {throw Problem.access}
    }
    static func clear() throws {
        let status = SecItemDelete(key as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Problem.access }
    }
}

@MainActor
final class Library: ObservableObject {
    @Published var items: [Recording] = []
    @Published var busy = false
    @Published var connected = false
    @Published var message = ""
    private var proof = ""
    private var state = ""
    private var access = ""
    private var deadline = Date.distantPast
    @Published var tasks:[Todo] = []
    struct SpeakerFile:Codable {var names:[String:[String:String]];var rev:String}
    @Published var speakers:SpeakerFile?
    @Published var naming = false
    func loadNames() async {
        guard connected,!naming else {return}
        naming = true
        defer {naming = false}
        do {
            let data = try await request("speakers")
            let file = try JSONDecoder().decode(SpeakerFile.self,from:data)
            if connected {speakers = file}
        } catch { }
    }
    func saveNames(_ names:[String:String],for id:String) async -> Bool {
        guard !naming,var file = speakers else {return false}
        naming = true
        defer {naming = false}
        file.names[id] = names
        do {
            let bytes = try JSONEncoder().encode(file)
            let reply = try json(await request("renameSpeakers",body:bytes))
            guard connected,let rev = reply["rev"] as? String else {return false}
            file.rev = rev
            speakers = file
            return true
        } catch {return false}
    }
    @Published var saving = false
    @Published var taskStatus = ""
    private var revision:String?
    private var versionURL:URL { cache.appendingPathExtension("rev") }
    private var cache:URL { FileManager.default.urls(for:.cachesDirectory,in:.userDomainMask)[0].appendingPathComponent("Library.sqlite") }

    func refreshTasks() async {
        guard !saving else {return}
        saving = true
        defer {saving = false}
        do {
            let result = try JSONDecoder().decode(AgendaFile.self,from:await request("agenda"))
            guard connected else {return}
            tasks = result.tasks
            revision = result.rev
            taskStatus = ""
        } catch {taskStatus = "Agenda offline. Refresh to reconnect."}
    }
    func change(_ todo:Todo, remove:Bool = false) async -> Bool {
        guard !saving,let revision else {taskStatus = "Refresh Agenda and try again.";return false}
        var next = tasks.filter{$0.id != todo.id}
        if !remove {
            if next.contains(where:{$0.source == todo.source && $0.text.lowercased() == todo.text.lowercased()}) {taskStatus = "Already in Agenda.";return false}
            next.insert(todo,at:0)
        }
        saving = true
        defer {saving = false}
        do {
            let data = try JSONEncoder().encode(AgendaFile(tasks:next,rev:revision))
            let result = try json(await request("tasks",body:data))
            guard connected,let rev = result["rev"] as? String else {return false}
            self.revision = rev
            tasks = next
            taskStatus = "Agenda saved"
            return true
        } catch {taskStatus = "Couldn’t save. Refresh to check for changes on another device.";return false}
    }
    private struct Login: Codable {
        let access: String
        let user: String
        let expiry: Date
    }

    func prepare(_ request: ASAuthorizationAppleIDRequest) {
        message = ""
        proof = (try? random()) ?? ""
        state = UUID().uuidString
        request.state = state
        request.requestedScopes = [.email]
        request.nonce = SHA256.hash(data: Data(proof.utf8)).map { String(format:"%02x",$0) }.joined()
    }
    func finish(_ result: Result<ASAuthorization,Error>) async {
        guard !busy else {return}
        busy = true
        defer { busy = false; proof = ""; state = "" }
        var hint = "Apple did not return a sign-in credential. Check your Apple Account in Settings."
        do {
            let authorization = try result.get()
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  credential.state == state, !proof.isEmpty, let data = credential.identityToken else {throw Problem.access}
            hint = "The sign-in service returned an incomplete session. Please try again."
            let response = try await request("native",["token":String(decoding:data,as:UTF8.self),"proof":proof])
            guard let token = try json(response)["session"] as? String else {throw Problem.access}
            let login = Login(access:token,user:credential.user,expiry:Date().addingTimeInterval(86300))
            hint = "Couldn’t save the session. Unlock your device and try again."
            try Keychain.save(JSONEncoder().encode(login).base64EncodedString())
            await start(login)
        } catch let error as ASAuthorizationError {
            message = error.code == .canceled ? "Sign-in cancelled." : "Apple sign-in failed (\(error.code.rawValue)). Check your Apple Account in Settings."
        } catch let error as SignInFailure {
            message = error.status == 401 ? "Apple verification failed. Check that Personal has your authorised email under Settings → Apple Account → Sign in with Apple." : "Sign-in service error (\(error.status)). Try again shortly."
        } catch let error as URLError {
            message = "Couldn’t reach Personal (\(error.code.rawValue)). Check your connection."
        } catch { message = hint }
    }
    private func start(_ login:Login) async {
        access = login.access
        deadline = login.expiry
        connected = true
        busy = false
        await load()
    }
    func restore() async {
        var old = Keychain.key
        old[kSecAttrAccount as String] = "dropbox"
        SecItemDelete(old as CFDictionary)
        guard let raw = Keychain.read(), let data = Data(base64Encoded:raw),
              let login = try? JSONDecoder().decode(Login.self,from:data), login.expiry > Date() else {return}
        busy = true
        defer {busy = false}
        do {
            let status = try await ASAuthorizationAppleIDProvider().credentialState(forUserID:login.user)
            guard status == .authorized else {logout();return}
            await start(login)
        } catch {
            if FileManager.default.fileExists(atPath:cache.path), login.expiry > Date() { await start(login) }
            else {message = "Sign in again to open your library."}
        }
    }
    func logout() {
        speakers = nil; tasks = []; revision = nil; taskStatus = ""; try? FileManager.default.removeItem(at:cache); try? FileManager.default.removeItem(at:versionURL)
        access = ""; items = []; connected = false; message = ""; deadline = .distantPast
        do {try Keychain.clear()} catch {message = "Unlock your device and sign out again."}
    }
    func expireIfNeeded() {
        if connected && deadline <= Date() {logout()}
    }
    private func request(_ op:String, _ fields:[String:String] = [:], body:Data? = nil) async throws -> Data {
        var req = URLRequest(url:URL(string:"https://personal.ketanrajpal.dev/api/apple?op="+op)!)
        req.httpMethod = "POST"
        req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        req.httpBody = try body ?? JSONEncoder().encode(fields)
        if op != "native" {
            guard connected, deadline > Date() else {logout();throw Problem.access}
            req.setValue("Bearer "+access,forHTTPHeaderField:"Authorization")
        }
        let (data,response) = try await session.data(for:req)
        let status = (response as? HTTPURLResponse)?.statusCode
        if op == "native" && status != 200 {throw SignInFailure(status:status ?? 0)}
        if status == 401 && op != "native" {logout()}
        guard status == 200 else {throw Problem.access}
        return data
    }
    func audioURL(_ path:String) async throws -> URL {
        let result = try json(await request("play",["path":path]))
        guard let link = result["link"] as? String, let url = URL(string:link), url.scheme == "https" else {throw Problem.access}
        return url
    }
    func load() async {
        guard !busy else {return}
        busy = true; message = ""
        defer {busy = false}
        do {
            if items.isEmpty,let saved = try? Data(contentsOf:cache),let rows = try? await Task.detached(operation:{try readIndex(saved)}).value,connected {
                items = rows
            }
            let current = try json(await request("meta"))["rev"] as? String
            let previous = try? String(contentsOf:versionURL,encoding:.utf8)
            if items.isEmpty || current == nil || previous != current {
                let bytes = try await request("index")
                let records = try await Task.detached { try readIndex(bytes) }.value
                guard connected else {return}
                items = records
                try? FileManager.default.removeItem(at:versionURL)
                if let current {
                    try bytes.write(to:cache,options:[.atomic,cacheProtection])
                    try Data(current.utf8).write(to:versionURL,options:[.atomic,cacheProtection])
                }
            }
            if items.isEmpty {message = "No recordings in the library yet."}
        } catch {
            message = !connected ? "Sign in again to continue." : items.isEmpty ? "Can’t refresh. Check your connection." : "Saved library · Refresh unavailable"
        }
        if connected {await refreshTasks();await loadNames()}
    }
}

private func readIndex(_ data: Data) throws -> [Recording] {
    let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try data.write(to:path,options:cacheProtection)
    defer {try? FileManager.default.removeItem(at:path)}
    var db: OpaquePointer?
    defer {sqlite3_close(db)}
    guard sqlite3_open_v2(path.path,&db,SQLITE_OPEN_READONLY,nil) == SQLITE_OK else {throw Problem.library}
    sqlite3_exec(db,"PRAGMA trusted_schema=OFF",nil,nil,nil)
    var statement: OpaquePointer?
    defer {sqlite3_finalize(statement)}
    let modern = sqlite3_table_column_metadata(db,nil,"records","suggestions",nil,nil,nil,nil,nil) == SQLITE_OK
    let extra = modern ? "suggestions" : "NULL"
    let sql = "SELECT id,title,recorded,summary,segments,audio,duration,"+extra+" FROM records ORDER BY recorded DESC"
    guard sqlite3_prepare_v2(db,sql,-1,&statement,nil) == SQLITE_OK else {throw Problem.library}
    func value(_ n:Int32) -> String {
        guard let text = sqlite3_column_text(statement,n) else {return ""}
        return String(cString:text)
    }
    var rows:[Recording] = []
    while true {
        let result = sqlite3_step(statement)
        if result == SQLITE_DONE {return rows}
        guard result == SQLITE_ROW else {throw Problem.library}
        let lines = try JSONSerialization.jsonObject(with:Data(value(4).utf8)) as? [[String:Any]] ?? []
        let text = lines.map { line in
            let speaker = line["speaker"] as? String ?? (line["speaker"] as? NSNumber)?.stringValue ?? ""
            return (speaker.isEmpty ? "" : speaker+": ") + (line["text"] as? String ?? "")
        }.joined(separator:"\n\n")
        let stamp = value(2)
        let date = (try? Date(stamp,strategy:.iso8601)) ?? (try? Date(stamp,strategy:.iso8601.time(includingFractionalSeconds:true)))
        let recorded = date ?? (try? Date(String(stamp.prefix(10)),strategy:.iso8601.year().month().day()))
        let day = recorded?.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).year()) ?? String(stamp.prefix(10))
        let time = date?.formatted(date:.omitted,time:.shortened) ?? String(stamp.dropFirst(11).prefix(5))
        let duration = sqlite3_column_double(statement,6)
        let end = (lines.last?["end"] as? NSNumber)?.doubleValue ?? 0
        let divisor = end > 86400 || (duration > 0 && end > duration*50) ? 1000.0 : 1.0
        let passages = lines.map { line -> Passage in
            let raw = (line["start"] as? NSNumber)?.doubleValue
            let start = raw.flatMap { $0 >= 0 && $0 < 1e10 ? $0/divisor : nil }
            let words = [line["text"] as? String,line["original"] as? String].compactMap{$0}.filter{!$0.isEmpty}
            return Passage(speaker:line["speaker"] as? String ?? (line["speaker"] as? NSNumber)?.stringValue ?? "",text:words.joined(separator:"\n"),start:start)
        }
        let reminders = try? JSONDecoder().decode([String].self,from:Data(value(7).utf8))
        let stale = !modern && (value(3).contains("summarizationId") || value(3).contains("globalActionItemId"))
        let readable = stale ? "Refresh the library online to load these notes." : value(3)
        rows.append(Recording(id:value(0),title:value(1),date:day,summary:readable,transcript:text,audio:value(5),time:time,duration:duration,passages:passages,stamp:recorded,pocketTasks:reminders))

    }
}
#endif
