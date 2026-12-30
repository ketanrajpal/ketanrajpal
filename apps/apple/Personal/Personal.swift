import SwiftUI
#if os(iOS) || os(macOS)
import AuthenticationServices
import LocalAuthentication
#endif

@main
struct PersonalApp: App {
    var body: some Scene {
        #if os(macOS)
        Window("Personal",id:"workspace") { MacWorkspace().frame(minWidth:960,minHeight:620) }
            .defaultSize(width:1240,height:800)
        #else
        WindowGroup { Home() }
        #endif
    }
}

#if os(iOS) || os(macOS)
// ThinqBridge/teg-shared 886a915 · app/src/index.css
extension Color {
    static func pair(_ light:Int,_ dark:Int) -> Color {
        #if os(macOS)
        Color(nsColor:NSColor(name:nil) { appearance in
            let value = appearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed:CGFloat(value >> 16)/255,green:CGFloat((value >> 8)&255)/255,blue:CGFloat(value&255)/255,alpha:1)
        })
        #else
        Color(uiColor:UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark:light
            return UIColor(red:CGFloat(value >> 16)/255,green:CGFloat((value >> 8)&255)/255,blue:CGFloat(value&255)/255,alpha:1)
        })
        #endif
    }
    static let canvas = pair(0xfaf9f5,0x121315)
    static let subtle = pair(0xf5f5f7,0x1d1d1f)
    static let elevated = pair(0xffffff,0x2c2c2e)
    static let ink = pair(0x111318,0xfaf9f5)
    static let muted = pair(0x6e6e73,0xa1a1a6)
    static let edge = pair(0xe8e8ed,0x2c2c2e)
    static let outline = pair(0xd2d2d7,0x424245)
    static let brand = pair(0xfc5234,0xfc5234)
    static let action = pair(0x020617,0xa7301a)
    static let hyperlink = pair(0x204bb6,0x95b8ff)
}
struct SharedControl: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.subheadline).foregroundStyle(Color.ink)
            .padding(.horizontal,10).frame(minHeight:44).background(configuration.isPressed ? Color.edge:Color.subtle,in:Capsule())
    }
}
extension View {
    func sharedPanel(_ radius:CGFloat = 12) -> some View {
        self.background(Color.elevated,in:RoundedRectangle(cornerRadius:radius))
            .overlay(RoundedRectangle(cornerRadius:radius).stroke(Color.edge))
    }
}
struct Passage: Hashable {
    let speaker, text: String
    let start: Double?
}
extension Recording {
    var length: String {
        let seconds = Int(min(864000,max(0,duration)))
        if seconds == 0 {return ""}
        if seconds < 60 {return "\(seconds) sec"}
        if seconds < 3600 {return "\(seconds/60) min"}
        return "\(seconds/3600) hr \(seconds%3600/60) min"
    }
}
#endif

struct Recording: Identifiable, Hashable {
    let id: String
    let title: String
    let date: String
    let summary: String
    let transcript: String
    let audio: String
    #if os(iOS) || os(macOS)
    var time = ""
    var duration = 0.0
    var passages: [Passage] = []
    var stamp:Date? = nil
    var pocketTasks:[String]? = nil
    #endif
}

#if !os(macOS)
struct Home: View {
    @State private var query = ""
    @State private var related = [String]()
    @State private var searchStatus = ""
    @State private var selected: Recording?
    @State private var tab = 0
    #if os(iOS)
    @State private var page: Page = .conversations
    @State private var adding = false
    @State private var beforeSearch:Page = .conversations
    @State private var launching = true
    @State private var locked = true
    @State private var unlocking = false
    @State private var lockError = ""
    @State private var moment:Double?
    @ObservedObject private var voice = VoiceRoute.shared
    func navigate(_ destination:Page) {
        if destination == .ask && page != .ask {beforeSearch = page}
        selected = nil; moment = nil; page = destination
    }
    func voiceSearch() {
        guard !locked,library.connected,!voice.query.isEmpty else {return}
        navigate(.ask); query = voice.query; voice.query = ""
    }
    func unlock() async {
        guard !unlocking else {return}
        unlocking = true
        defer {unlocking = false}
        do {
            let context = LAContext()
            if try await context.evaluatePolicy(.deviceOwnerAuthentication,localizedReason:"Open your conversations and agenda"), library.connected,phase != .background {
                locked = false; lockError = ""; voiceSearch()
            }
        } catch {lockError = "Unlock with Face ID, Touch ID or your device passcode."}
    }
    @ViewBuilder var workspace:some View {
        if locked {
            Spacer()
            Image("Mark").padding(10).background(.white,in:RoundedRectangle(cornerRadius:16))
            Button {Task {await unlock()}} label:{Label("Unlock Personal",systemImage:"faceid")}.buttonStyle(SharedControl()).disabled(unlocking)
            Text(lockError).font(.caption)
            Spacer()
        } else {
            if let item = selected {
                VStack(alignment:.leading,spacing:4) { Playback(item:item,library:library,tab:$tab,moment:moment){selected = nil;moment = nil} }
            } else if wide || page == .ask {
                destination(page)
            } else {
                TabView(selection:Binding(get:{[Page.people,.week,.timeline].contains(page) ? Page.conversations : page},set:{navigate($0)})) {
                    Tab("Agenda",systemImage:Page.agenda.icon,value:Page.agenda){destination(.agenda)}
                    Tab("Conversations",systemImage:Page.conversations.icon,value:Page.conversations){
                        destination([Page.people,.week,.timeline].contains(page) ? page : .conversations)
                    }
                }

                .tint(Color.hyperlink)
            }
        }
    }
    func destination(_ dest:Page) -> some View {
        VStack(alignment:.leading,spacing:8) {
            if dest == .conversations || dest == .ask {
                LibrarySearch(library:library,searching:dest == .ask,items:items,query:dest == .ask ? $query : .constant(""),related:dest == .ask ? $related : .constant([]),status:dest == .ask ? $searchStatus : .constant("")) { item, transcript, start in
                    selected = item; moment = start; tab = transcript ? 1 : 0
                }
            } else if dest == .agenda {
                AgendaView(library:library){selected = $0;tab = 0;moment = nil}
            } else {
                Explore(library:library,page:dest){selected = $0;tab = 0;moment = nil}.id(dest)
            }
        }.padding(.horizontal,22).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
         .background(Color.canvas.ignoresSafeArea())
         .tint(Color.hyperlink)
    }
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.colorScheme) private var scheme
    @AppStorage("personal-theme") private var theme = "system"
    var wide:Bool {widthClass == .regular && library.connected && !locked}
    var themeButton:some View {
        Button {theme = scheme == .dark ? "light":"dark"} label:{
            Image(systemName:scheme == .dark ? "sun.max":"moon").frame(width:44,height:44)
        }.accessibilityLabel("Switch appearance")
    }
    var sidebar:some View {
        VStack(alignment:.leading,spacing:4) {
            HStack { Image("Mark").padding(5).background(.white,in:RoundedRectangle(cornerRadius:14));Text("Personal") }.font(.title2.bold()).frame(height:80).padding(.bottom,28)
            ForEach(Page.allCases,id:\.self){ dest in
                Button {navigate(dest)} label:{
                    HStack(spacing:12) {
                        Image(systemName:dest.icon).frame(width:18)
                        Text(dest.rawValue).font(.subheadline.weight(page == dest ? .medium:.regular))
                    }.padding(.horizontal,12).frame(maxWidth:.infinity,minHeight:44,alignment:.leading)
                    .foregroundStyle(page == dest ? Color.ink:Color.muted)
                    .background(page == dest ? Color.elevated:Color.clear,in:RoundedRectangle(cornerRadius:20))
                }.buttonStyle(.plain).accessibilityAddTraits(page == dest ? .isSelected:[])
            }
            Spacer()
        }.padding(.horizontal,20).padding(.vertical,24).frame(width:256).background(Color.canvas.ignoresSafeArea())
    }
    @StateObject private var library = Library()
    @Environment(\.scenePhase) private var phase
    var items: [Recording] { library.items }
    #else
    let items = [
        Recording(id:"1", title:"Studio catch-up", date:"8 Mar 2026", summary:"Send the poster proofs to the printer.", transcript:"Avery: The blue ink worked best.\n\nJo: Let's try recycled paper.", audio:""),
        Recording(id:"2", title:"Morning walk", date:"8 Mar 2026", summary:"Walk along the lighthouse path at nine.", transcript:"Jo: Bring a flask of coffee for the walk.", audio:""),
        Recording(id:"3", title:"Book club", date:"7 Mar 2026", summary:"Invite Maya to the next meeting.", transcript:"Avery: I liked the story about the lighthouse.", audio:"")
    ]
    #endif
    #if !os(iOS)
    var filtered: [Recording] {
        items.filter { item in
            query.isEmpty || (item.title+" "+item.summary+" "+item.transcript+" "+item.date).lowercased().contains(query.lowercased())
        }
    }
    #endif
    var body: some View {
        #if os(iOS)
        HStack(spacing:0) {
            if wide { sidebar; Divider() }
            screen
        }.background(Color.canvas.ignoresSafeArea())
         .preferredColorScheme(theme == "system" ? nil : theme == "dark" ? .dark : .light)
        #else
        screen
        #endif
    }
    #if os(iOS)
    private var identity:some View {
        VStack(spacing:16) {
            HStack(spacing:7) {
                Image("Mark").resizable().scaledToFit().padding(9)
                    .frame(width:60,height:60).background(.white,in:Circle())
                Rectangle().fill(Color.hyperlink).frame(width:60,height:60)
                Circle().fill(Color.yellow).frame(width:60,height:60)
                    .frame(width:30,alignment:.leading).clipped()
            }.accessibilityHidden(true)
            Text("Personal").font(.largeTitle.weight(.heavy)).tracking(-1)
                .minimumScaleFactor(0.75).accessibilityAddTraits(.isHeader)
        }
    }

    private var entry:some View {
        GeometryReader { bounds in
            ScrollView {
                VStack(spacing:0) {
                    Spacer(minLength:28)
                    identity
                    Spacer(minLength:44)
                    VStack(spacing:16) {
                        if !library.message.isEmpty && !launching {
                            Text(library.message).font(.callout)
                                .fixedSize(horizontal:false,vertical:true)
                        }
                        SignInWithAppleButton(.signIn,onRequest:{request in
                            library.prepare(request)
                        },onCompletion:{result in
                            Task {await library.finish(result)}
                        })
                        .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
                        .frame(maxWidth:.infinity).frame(height:54)
                        .clipShape(Capsule()).disabled(library.busy || launching)
                        Text("Choose **Share My Email** when prompted.")
                            .font(.subheadline).foregroundStyle(Color.muted)
                            .fixedSize(horizontal:false,vertical:true)
                    }
                    .frame(maxWidth:360)
                    .opacity(launching || library.busy ? 0 : 1)
                    .accessibilityHidden(launching || library.busy)
                    .overlay {
                        if launching || library.busy {ProgressView().accessibilityLabel(launching ? "Opening Personal" : "Signing in")}
                    }
                    .padding(.bottom,28)
                }
                .multilineTextAlignment(.center)
                .padding(.horizontal,12)
                .frame(maxWidth:.infinity,minHeight:bounds.size.height)
            }.scrollBounceBehavior(.basedOnSize)
        }
    }
    #endif
    var screen:some View {
        VStack(alignment: .leading, spacing: 8) {
            #if os(iOS)
            if selected == nil && library.connected && !locked {
                HStack(spacing:10) {
                        Menu {
                            if !wide {
                                ForEach([Page.conversations,.people,.timeline,.week],id:\.self){dest in
                                    Button(dest.rawValue,systemImage:dest.icon){navigate(dest)}
                                }
                                Divider()
                            }
                            Button("Refresh",systemImage:"arrow.clockwise") {Task {await library.load()}}
                            Button(scheme == .dark ? "Light mode":"Dark mode",systemImage:scheme == .dark ? "sun.max":"moon"){theme = scheme == .dark ? "light":"dark"}
                            Button("Sign out",systemImage:"rectangle.portrait.and.arrow.right",role:.destructive) {library.logout()}
                        } label:{
                            Image("Mark").resizable().scaledToFit().frame(width:30,height:30).padding(7).background(.white,in:Circle())
                        }.accessibilityLabel("Menu and account")
                        Text(page.rawValue).font(.title2.weight(.bold)).tracking(-0.5)
                            .minimumScaleFactor(0.65).lineLimit(1).accessibilityAddTraits(.isHeader)
                            .frame(maxWidth:.infinity,alignment:.leading)
                        HStack(spacing:4) {
                            Button {adding = true} label:{Image(systemName:"plus").frame(width:46,height:46)}.accessibilityLabel("Add to Agenda")
                            Button {navigate(page == .ask ? beforeSearch : .ask)} label:{Image(systemName:page == .ask ? "xmark":"magnifyingglass").frame(width:46,height:46)}.accessibilityLabel(page == .ask ? "Close search":"Search")
                        }.font(.title3).foregroundStyle(Color.ink).padding(.horizontal,5).glassEffect(.regular,in:Capsule())
                         .sheet(isPresented:$adding){TaskComposer(library:library,source:"",draft:"")}
                }.padding(.horizontal,16).padding(.vertical,8)
            }
            if !library.connected {
                entry
            } else {
                if library.busy { ProgressView().padding(.horizontal,16) }
                if !library.message.isEmpty { Text(library.message).font(.callout).padding(.horizontal,16) }
                workspace
            }
            #else
            content
            #endif
        }
        #if os(iOS)
        .padding(.horizontal,(!library.connected || locked || selected != nil) ? 16:0)
        .frame(maxWidth:library.connected ? 980:420,maxHeight:.infinity)
        .frame(maxWidth:.infinity).background(Color.canvas.ignoresSafeArea()).foregroundStyle(Color.ink).tint(Color.hyperlink)
        .overlay {if phase != .active { Color.canvas.ignoresSafeArea() }}
        .overlay {
            if launching && library.connected {
                entry.background(Color.canvas.ignoresSafeArea())
            }
        }
        .onChange(of:library.connected){_,connected in if connected {launching = false}}
        .task {await library.restore();launching = false}
        .onChange(of:voice.query){_,_ in voiceSearch()}
        .onChange(of:phase) { _, state in
            if state == .background {locked = true;selected = nil}
            if state == .active { library.expireIfNeeded() }
        }
        .onChange(of:library.connected) { _, connected in
            locked = true
            if connected {Task {await unlock()}}
            if !connected { voice.query = ""; page = .conversations; related = []; searchStatus = ""; selected = nil; query = "" }
        }
        .onReceive(NotificationCenter.default.publisher(for: ASAuthorizationAppleIDProvider.credentialRevokedNotification)) { _ in library.logout() }
        #endif
    }
    #if !os(iOS)
    @ViewBuilder var content: some View {
        if let item = selected {
            Button("‹  Recordings") { selected = nil }
            Text(item.title).font(.title2).bold()
            Text(item.date).font(.caption).foregroundColor(.secondary)
            HStack {
                Button("Summary") { tab = 0 }
                Spacer()
                Button("Transcript") { tab = 1 }
            }
            Divider()
            ScrollView {
                Text(tab == 0 ? item.summary : item.transcript).frame(maxWidth:.infinity,alignment:.leading)
            }
        } else {
            TextField("Search recordings and transcripts",text:$query)
                .padding().background(Color.gray.opacity(0.12)).cornerRadius(14)
            Text("\(filtered.count) recordings").font(.caption).foregroundColor(.secondary)
            ScrollView {
                VStack(spacing:12) {
                    ForEach(filtered) { item in
                        Button {
                            selected = item
                            tab = 0
                        } label: {
                            HStack(spacing:14) {
                                Text("▏▌▎").font(.headline).foregroundColor(.purple)
                                VStack(alignment:.leading,spacing:5) {
                                    Text(item.title).font(.headline).foregroundColor(.primary)
                                    Text(item.date).font(.caption).foregroundColor(.secondary)
                                    Text(String(item.summary.prefix(105))).font(.subheadline).foregroundColor(.secondary).lineLimit(2)
                                }
                                Spacer()
                                Text("›")
                            }.padding().background(Color.purple.opacity(0.08)).cornerRadius(18)
                        }
                    }
                }
            }
        }
    }
    #endif
}

#endif
#if os(iOS) || os(macOS)
@MainActor func copyPassage(_ text:String) {
    #if os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text,forType:.string)
    #else
    UIPasteboard.general.string = text
    #endif
}
extension View {
    func inlineHeading() -> some View {
        #if os(macOS)
        self.frame(minWidth:440,minHeight:330)
        #else
        self.navigationBarTitleDisplayMode(.inline)
        #endif
    }
    func editorSize() -> some View {
        #if os(macOS)
        self.frame(width:500,height:450).padding()
        #else
        self.presentationDetents([.medium,.large])
        #endif
    }
}
#endif

#if os(macOS)
import AppKit
struct MacWorkspace:View {
    @StateObject private var library = Library()
    @Environment(\.scenePhase) private var phase
    @State private var page = Page.conversations
    @State private var selection:Recording?
    @State private var tab = 0
    @State private var moment:Double?
    @State private var query = ""
    @State private var related:[String] = []
    @State private var status = ""
    @State private var adding = false
    @State private var unlocked = false
    @State private var authenticating = false
    @State private var error = ""
    @ObservedObject private var voice = VoiceRoute.shared
    func lock() {
        unlocked = false
        adding = false
        selection = nil
        query = ""; related = []; status = ""
    }
    func unlock() async {
        guard !authenticating,library.connected else {return}
        authenticating = true
        defer {authenticating = false}
        let context = LAContext()
        let ok = try? await context.evaluatePolicy(.deviceOwnerAuthentication,localizedReason:"Open your work library")
        unlocked = ok == true && library.connected
        error = unlocked ? "" : "Unlock with Touch ID or your Mac password."
        if unlocked {handleVoice()}
    }
    func handleVoice() {
        guard unlocked,!voice.query.isEmpty else {return}
        page = .ask;query = voice.query;voice.query = ""
    }
    func open(_ item:Recording,_ transcript:Bool = false,_ start:Double? = nil) {
        tab = transcript ? 1 : 0
        moment = start
        selection = item
    }
    var body:some View {
        Group {
            if library.connected && unlocked {
                desktop
            } else {
                VStack(spacing:20) {
                    Image("Mark").resizable().scaledToFit().frame(width:60,height:60)
                    Text("Personal").font(.largeTitle.bold())
                    if library.connected {
                        Button("Unlock Personal"){Task {await unlock()}}.disabled(authenticating)
                        Text(error)
                        Button("Sign out"){library.logout()}
                    } else {
                        Text("Use your authorised Apple Account and share your email.")
                        SignInWithAppleButton(.signIn,onRequest:{library.prepare($0)},onCompletion:{result in Task {await library.finish(result)}})
                            .frame(width:240,height:40).disabled(library.busy)
                    }
                    if library.busy {ProgressView()}
                    Text(library.message).foregroundStyle(.secondary)
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
            }
        }.background(Color.canvas)
        .task {await library.restore()}
        .onChange(of:library.connected){_,connected in
            lock()
            if connected {Task {await unlock()}}
        }
        .onChange(of:voice.query){_,_ in handleVoice()}
        .onChange(of:phase){_,state in
            if state == .active {library.expireIfNeeded()}
            if state == .background {lock()}
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.sessionDidResignActiveNotification)){_ in lock()}
        .onReceive(NotificationCenter.default.publisher(for:ASAuthorizationAppleIDProvider.credentialRevokedNotification)){_ in library.logout()}
    }
    var desktop:some View {
        NavigationSplitView {
            List(Page.allCases,id:\.self,selection:Binding<Page?>(get:{page},set:{if let next = $0 {page = next}})) { dest in
                Label(dest.rawValue,systemImage:dest.icon).tag(dest).padding(.vertical,5)
            }.navigationSplitViewColumnWidth(min:170,ideal:195)
            .safeAreaInset(edge:.bottom) {
                VStack {
                    Button("Lock"){lock()}.keyboardShortcut("l")
                    Button("Sign out"){library.logout()}
                }.padding()
            }
        } content:{
            VStack(alignment:.leading) {
                if library.busy {ProgressView().controlSize(.small)}
                if !library.message.isEmpty {Text(library.message).font(.caption)}
                browser
            }.padding(16).navigationTitle(page.rawValue)
             .navigationSplitViewColumnWidth(min:305,ideal:375)
        } detail:{
            if let item = selection {
                Playback(item:item,library:library,tab:$tab,moment:moment){selection = nil}
                    .id(item.id).padding(20).frame(minWidth:370)
            } else {
                ContentUnavailableView("Select a conversation",systemImage:"waveform",description:Text("Read a summary, review the transcript or listen back."))
            }
        }.onChange(of:page){_,_ in selection = nil}
        .toolbar {
            Button("New task",systemImage:"plus"){adding = true}.keyboardShortcut("n")
            Button("Search",systemImage:"magnifyingglass"){page = .ask}.keyboardShortcut("f")
            Button("Refresh",systemImage:"arrow.clockwise"){Task {await library.load()}}.keyboardShortcut("r").disabled(library.busy)
        }
        .sheet(isPresented:$adding){TaskComposer(library:library,source:selection?.id ?? "",draft:"")}
    }
    @ViewBuilder var browser:some View {
        switch page {
        case .agenda:AgendaView(library:library){open($0)}
        case .conversations,.ask:
            LibrarySearch(library:library,searching:page == .ask,items:library.items,query:page == .ask ? $query:.constant(""),related:page == .ask ? $related:.constant([]),status:page == .ask ? $status:.constant("")) {open($0,$1,$2)}.id(page)
        default:Explore(library:library,page:page){open($0)}.id(page)
        }
    }
}
#endif
