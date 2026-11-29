// /xeneon-edge-mac: the sticky masthead.
const masthead = document.querySelector('.masthead');
const onScroll = () => masthead.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, {passive: true}); onScroll();
