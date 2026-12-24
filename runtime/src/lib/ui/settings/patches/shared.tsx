import { NavigationNative } from "@metro/common";
import { findByPropsLazy } from "@metro/wrappers";
import { ErrorBoundary } from "@ui/components";
import { RowConfig } from "@ui/settings";

const tabsNavigationRef = findByPropsLazy("getRootNavigationRef");

let mainPage: React.ComponentType | undefined;
/** The page shown when Discord opens Moggcord's route by itself: the Moggcord Mobile panel */
export const setMainPage = (page: React.ComponentType) => void (mainPage = page);

/**
 * Shown when Moggcord's page is opened without saying what to draw: Discord 355 can open the route by itself (its
 * settings search, or the screens it restores), and then there are no params. Moggcord's panel is drawn instead.
 */
function MainPage() {
    const Page = mainPage;
    return Page ? <Page /> : null;
}

export const CustomPageRenderer = React.memo((props: any) => {
    const navigation = NavigationNative.useNavigation();
    const route = NavigationNative.useRoute();

    // Only a page opened with no params at all falls back: a component may be an object (memo, forwardRef)
    const params = route?.params ?? props?.route?.params;
    const { render, ...args } = params ?? {};
    const PageComponent = params ? render : MainPage;

    React.useEffect(() => void navigation?.setOptions?.({ ...args }), []);

    return <ErrorBoundary><PageComponent /></ErrorBoundary>;
});

export function wrapOnPress(
    onPress: (() => unknown) | undefined,
    navigation?: any,
    renderPromise?: RowConfig["render"],
    screenOptions?: string | Record<string, any>,
    props?: any,
) {
    return async () => {
        if (onPress) return void onPress();

        const Component = await renderPromise!!().then(m => m.default);

        if (typeof screenOptions === "string") {
            screenOptions = { title: screenOptions };
        }

        navigation ??= tabsNavigationRef.getRootNavigationRef();
        navigation.navigate("BUNNY_CUSTOM_PAGE", {
            ...screenOptions,
            render: () => <Component {...props} />
        });
    };
}

