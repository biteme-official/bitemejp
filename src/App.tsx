import { useEffect } from "react";
import { Toaster } from "@/components/ui/toaster";
import { RestockCenter } from "@/components/product/RestockNotifyButton";
import { LaunchCenter } from "@/components/product/LaunchNotifyButton";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { trackPageView } from "@/lib/ga4-pageview";
import Index from "./pages/Index";
import ProductDetail from "./pages/ProductDetail";
import CheckoutReturn from "./pages/CheckoutReturn";
import ContactUs from "./pages/ContactUs";
import NotFound from "./pages/NotFound";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import TermsOfUse from "./pages/TermsOfUse";
import LineCallback from "./pages/LineCallback";
import LineLoginEntry from "./pages/LineLoginEntry";
import MyPage from "./pages/MyPage";
import WishlistPage from "./pages/WishlistPage";
import Checkout from "./pages/Checkout";
import CartRestore from "./pages/CartRestore";
import AdminDashboard from "./pages/AdminDashboard";
import TokushoHo from "./pages/TokushoHo";
import About from "./pages/About";
import BfCoupon from "./pages/BfCoupon";
import BlackFriday from "./pages/BlackFriday";
import DiscountRedirect from "./pages/DiscountRedirect";
import AffiliateLink from "./pages/AffiliateLink";
import AffiliateTerms from "./pages/AffiliateTerms";
import AffiliateJoin from "./pages/AffiliateJoin";
import Partner from "./pages/Partner";
import BlogList from "./pages/BlogList";
import BlogPost from "./pages/BlogPost";
import { LineFloatingButton } from "./components/layout/LineFloatingButton";
import { NoticeBanner } from "./components/layout/NoticeBanner";
import { LoginBanner } from "./components/layout/LoginBanner";
import { useCartStore } from "@/stores/cartStore";
import { WishlistSync } from "@/lib/wishlistSync";

const queryClient = new QueryClient();

function GA4PageViewTracker() {
  const location = useLocation();
  useEffect(() => {
    trackPageView(location.pathname + location.search);
  }, [location.pathname, location.search]);
  return null;
}

// 체크아웃 후 사이트 복귀 시 장바구니 자동 클리어
function CheckoutReturnGuard() {
  const clearCart = useCartStore((state) => state.clearCart);
  useEffect(() => {
    if (sessionStorage.getItem('checkout_pending')) {
      sessionStorage.removeItem('checkout_pending');
      clearCart();
    }
  }, [clearCart]);
  return null;
}

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <BrowserRouter>
        <GA4PageViewTracker />
        <CheckoutReturnGuard />
        <WishlistSync />
        <Toaster />
        <Sonner closeButton />
        <NoticeBanner />
        <LoginBanner />
        {/* 🔴 라우트를 추가·변경하면 middleware.ts 의 KNOWN_ROUTES 도 함께 — 없으면 검색로봇에게 404 가 나간다 */}
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/product/:id" element={<ProductDetail />} />
          <Route path="/checkout" element={<Checkout />} />
          {/* LINE 담기 이탈 저니의 복구 링크 — 카트를 되살린다.
              `/r/...` 이 지금 쓰는 짧은 형식이고, `/cart/restore` 는 이미 나간 옛 링크용이다 */}
          <Route path="/r/:c" element={<CartRestore />} />
          <Route path="/cart/restore" element={<CartRestore />} />
          <Route path="/checkout-return" element={<CheckoutReturn />} />
          <Route path="/contact" element={<ContactUs />} />
          <Route path="/privacy" element={<PrivacyPolicy />} />
          <Route path="/terms" element={<TermsOfUse />} />
          <Route path="/auth/line/callback" element={<LineCallback />} />
          {/* LINE 리치메뉴·웰컴 메시지 CTA 가 여는 로그인 진입 경로 */}
          <Route path="/line-login" element={<LineLoginEntry />} />
          <Route path="/mypage" element={<MyPage />} />
          <Route path="/wishlist" element={<WishlistPage />} />
          <Route path="/admin" element={<AdminDashboard />} />
          <Route path="/tokusho" element={<TokushoHo />} />
          <Route path="/about" element={<About />} />
          <Route path="/bf" element={<BfCoupon />} />
          <Route path="/black-friday" element={<BlackFriday />} />
          <Route path="/discount/:code" element={<DiscountRedirect />} />
          <Route path="/a/:code" element={<AffiliateLink />} />
          <Route path="/blog" element={<BlogList />} />
          <Route path="/blog/:slug" element={<BlogPost />} />
          {/* 상품 페이지 훅으로 프로그램이 공개되므로 모집 페이지도 새 가입 화면으로 (#178) */}
          <Route path="/affiliate" element={<AffiliateJoin />} />
          <Route path="/affiliate/terms" element={<AffiliateTerms />} />
          <Route path="/partner" element={<Partner />} />
          <Route path="/partner/join" element={<AffiliateJoin />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
        <LineFloatingButton />
        {/* 재입고 LINE 알림 — 로그인 후 자동 신청·옵션 선택·친구추가 시트 (#219) */}
        <RestockCenter />
        {/* 출시 예정 상품 오픈 LINE 알림 — 로그인 후 자동 신청·친구추가 시트 (#248) */}
        <LaunchCenter />
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
