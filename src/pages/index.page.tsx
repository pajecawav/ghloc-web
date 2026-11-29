import { definePage } from "@pajecawav/yamf";
import IndexPageContent from "./components/IndexPageContent.island";
import { getRandomRepo } from "./components/randomRepos";

export default definePage({
	// Workers Cache keeps a 200 without Cache-Control for 2 hours; say it explicitly
	cache: {
		maxAge: 60,
		swr: 7 * 24 * 60 * 60,
	},
	render: () => {
		// IndexPageContent is a full-page island; URL is available via useRouter on the client.
		return <IndexPageContent placeholder={getRandomRepo()} />;
	},
});
